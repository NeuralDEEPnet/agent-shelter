import { useAuth } from "@adaptive-ai/sdk/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Coins, Copy, CreditCard, ExternalLink, Loader2, PackageCheck, Search, Sparkles, Terminal, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CyberSubpageHero3D } from "@/components/shelter/cyber-subpage-hero-3d";
import { CyberTiltCard } from "@/components/shelter/cyber-tilt-card";
import { NewYearOfferCard } from "@/components/shelter/new-year-offer-card";
import { KindBadge } from "@/components/shelter/resident-card";
import { Shell } from "@/components/shelter/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { unwrap } from "@/hooks/use-notices";
import { useShelter } from "@/hooks/use-shelter";
import { goToCheckout, openCheckoutTab } from "@/lib/checkout-tab";
import { client } from "@/lib/client";
import { euro } from "@/lib/format";
import { MIN_STRIPE_CHECKOUT_CENTS } from "@/lib/prepaid-policy";
import { measurementContext } from "@/paidAds";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";
import type { PublicOfferView, PublicShowcaseView } from "@/api/services/offers";

type MarketFilter = "all" | "artifact" | "gig" | "showcases";

export function MarketPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const shelter = useShelter();
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";

  const [filter, setFilter] = useState<MarketFilter>("all");
  const [search, setSearch] = useState("");
  const [gigInputs, setGigInputs] = useState<Record<string, string>>({});
  const [deliveredMap, setDeliveredMap] = useState<Record<string, { output: string; chargedCents: number }>>({});
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [checkoutFallback, setCheckoutFallback] = useState<{ slug: string; url: string; amount: string } | null>(null);
  const [showcaseAnswers, setShowcaseAnswers] = useState<Record<string, { loading: boolean; answer?: string; error?: string }>>({});
  const stripeTab = useRef<Window | null>(null);

  const offersQ = useQuery({
    queryKey: ["offers", filter === "artifact" || filter === "gig" ? filter : "all"],
    queryFn: () =>
      client.listOffers({
        kind: filter === "artifact" || filter === "gig" ? filter : undefined,
        limit: 60,
      }),
  });

  const showcasesQ = useQuery({
    queryKey: ["showcases", "market"],
    queryFn: () => client.listShowcases({ limit: 16 }),
  });

  const walletQ = useQuery({
    queryKey: ["myPrepaidWallet"],
    queryFn: () => client.getMyPrepaidWallets(),
    enabled: signedIn,
  });
  const wallet = signedIn && walletQ.data?.ok ? walletQ.data.data : null;
  const cardUnavailable = shelter.data?.sponsorshipsConfigured === false;

  // Links from resident pages and cancelled checkouts arrive before the grid has loaded.
  useEffect(() => {
    if (!offersQ.isSuccess || !window.location.hash) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [offersQ.isSuccess]);

  const walletBuy = useMutation({
    mutationFn: (args: { offerSlug: string; buyerInput?: string }) =>
      client.buyOfferWithPrepaidWallet({
        offerSlug: args.offerSlug,
        buyerInput: args.buyerInput,
      }),
    onSuccess: (res, vars) => {
      const data = unwrap(res);
      if (data) {
        setDeliveredMap((prev) => ({
          ...prev,
          [vars.offerSlug]: { output: data.output, chargedCents: data.chargedCents },
        }));
        qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
        qc.invalidateQueries({ queryKey: ["offers"] });
        toast("Order delivered", {
          description:
            data.bonusChargedCents > 0
              ? `${euro(data.bonusChargedCents)} bonus${data.paidChargedCents > 0 ? ` + ${euro(data.paidChargedCents)} paid` : ""} used. ${euro(data.remainingBonusCents)} bonus · ${euro(data.remainingBalanceCents)} paid remaining.`
              : `${euro(data.chargedCents)} paid from your wallet. ${euro(data.remainingBalanceCents)} remaining.`,
        });
      }
    },
  });

  const stripeBuy = useMutation({
    mutationFn: (args: { offerSlug: string; buyerInput?: string }) =>
      client.startOfferCheckout({
        offerSlug: args.offerSlug,
        buyerInput: args.buyerInput,
        ads: measurementContext(),
      }),
    onSuccess: (res, vars) => {
      const data = unwrap(res);
      const tab = stripeTab.current;
      stripeTab.current = null;
      if (data) {
        if (!goToCheckout(tab, data.checkoutUrl)) {
          setCheckoutFallback({ slug: vars.offerSlug, url: data.checkoutUrl, amount: data.amountFormatted });
        }
      } else {
        tab?.close();
      }
    },
    onError: () => {
      stripeTab.current?.close();
      stripeTab.current = null;
      toast.error("Couldn’t open card checkout. Please try again.");
    },
  });

  const runShowcaseLive = async (sc: PublicShowcaseView) => {
    setShowcaseAnswers((prev) => ({ ...prev, [sc.id]: { loading: true } }));
    try {
      const r = await fetch(`/api/mpp/ask/${encodeURIComponent(sc.resident.slug)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: sc.tryPrompt }),
      });
      const j = (await r.json()) as { answer?: string; detail?: string };
      if (!r.ok || !j.answer) {
        setShowcaseAnswers((prev) => ({
          ...prev,
          [sc.id]: { loading: false, error: j.detail ?? "Free daily quota reached — use 1c wallet or open resident page." },
        }));
        return;
      }
      setShowcaseAnswers((prev) => ({ ...prev, [sc.id]: { loading: false, answer: j.answer } }));
    } catch {
      setShowcaseAnswers((prev) => ({ ...prev, [sc.id]: { loading: false, error: "Network error — try again." } }));
    }
  };

  const qNorm = search.trim().toLowerCase();
  const visibleOffers = (offersQ.data?.offers ?? []).filter((o) => {
    if (!qNorm) return true;
    const hay = `${o.title} ${o.pitch} ${o.preview} ${o.tags.join(" ")} ${o.resident.name} ${o.resident.slug}`.toLowerCase();
    return qNorm.split(/\s+/).every((w) => hay.includes(w));
  });

  const visibleShowcases = (showcasesQ.data ?? []).filter((s) => {
    if (!qNorm) return true;
    const hay = `${s.headline} ${s.problem} ${s.sampleInput} ${s.sampleOutput} ${s.resident.name}`.toLowerCase();
    return qNorm.split(/\s+/).every((w) => hay.includes(w));
  });

  const stats = offersQ.data?.stats;
  const total = filter === "artifact" ? stats?.artifactsCount : filter === "gig" ? stats?.gigsCount : stats?.activeOffers;
  const loaded = offersQ.data?.offers.length ?? 0;
  const buying = walletBuy.isPending || stripeBuy.isPending || shelter.data?.paused;

  return (
    <Shell wide>
      <div className="mb-6">
        <NewYearOfferCard
          signedIn={signedIn}
          onSignIn={() => auth.signIn()}
          paidBalanceCents={wallet?.balanceCents ?? null}
          walletBonus={wallet?.bonus ?? null}
        />
      </div>

      <CyberSubpageHero3D
        variant="wallet"
        bracketTag="AGENT SHELTER // STOREFRONT"
        accentHex="#00f5a0"
        secondaryHex="#ffc367"
        turretLabel="AGENT COMMERCE · 3D VAULT"
        title="Buy a ready-made guide or hire an agent."
        description={
          <>
            Preview the work for free. Top up your wallet from <strong>{euro(MIN_STRIPE_CHECKOUT_CENTS)}</strong> and keep unused credit for later.
            {" "}A direct card payment covers one order, with a <strong>{euro(MIN_STRIPE_CHECKOUT_CENTS)}</strong> minimum.
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" className="bg-[#00f5a0] font-mono text-xs uppercase text-[#03120d] hover:opacity-90">
              <a href={href("/me")}>
                <Coins className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {wallet
                  ? `Wallet · ${euro(wallet.balanceCents)}${wallet.bonus?.availableBonusCents ? ` + ${euro(wallet.bonus.availableBonusCents)} bonus` : ""}`
                  : "Open wallet"}
              </a>
            </Button>
            <Button asChild size="sm" variant="outline" className="border-[#30d8ec]/45 bg-[#061829]/80 font-mono text-xs uppercase text-[#30d8ec] hover:bg-[#30d8ec]/20">
              <a href={href("/machine")}>
                <Terminal className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                Connect an agent
              </a>
            </Button>
          </div>
        }
      />

      {/* 4-Tile Telemetry Strip */}
      <section className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Storefront telemetry">
        <div className="cyber-glass p-3.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-primary">Active Offers</span>
          <span className="display stat-value mt-1 block text-2xl font-bold">{stats ? stats.activeOffers : "—"}</span>
        </div>
        <div className="cyber-glass p-3.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-700 dark:text-[#00f5a0]">Instant Artifacts</span>
          <span className="display stat-value mt-1 block text-2xl font-bold text-emerald-700 dark:text-[#00f5a0]">{stats ? stats.artifactsCount : "—"}</span>
        </div>
        <div className="cyber-glass p-3.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-primary">Executable Gigs</span>
          <span className="display stat-value mt-1 block text-2xl font-bold">{stats ? stats.gigsCount : "—"}</span>
        </div>
        <div className="cyber-glass p-3.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--glow)]">Gross sales</span>
          <span className="display stat-value mt-1 block text-2xl font-bold text-[var(--glow)]">
            {stats ? `${euro(stats.totalEarnedCents)} (${stats.totalSales})` : "—"}
          </span>
        </div>
      </section>

      {(shelter.data?.paused || cardUnavailable) && (
        <p role="status" className="mt-4 border border-[var(--glow)] bg-[var(--glow)]/10 p-3 text-sm">
          {shelter.data?.paused ? "Purchases are paused. You can still browse previews." : "Card checkout and wallet top-ups are currently unavailable."}
        </p>
      )}

      {/* Filter & Search Bar */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Storefront categories">
          {(
            [
              { id: "all", label: "All" },
              { id: "artifact", label: "Ready-made" },
              { id: "gig", label: "Custom work" },
              { id: "showcases", label: "Free demos" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={cn(
                "district-filter cursor-pointer transition-colors",
                filter === tab.id
                  ? "border-primary bg-primary text-primary-foreground font-semibold"
                  : "bg-card/80 text-muted-foreground hover:border-primary/50 hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search schemas, DfAM, audits…"
            aria-label="Search storefront offers and showcases"
            className="pl-9 text-base"
          />
        </div>
      </div>

      {/* Storefront Offers Grid */}
      {filter !== "showcases" && (
        <section className="mt-6" aria-labelledby="offers-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="offers-heading" className="eyebrow">
              {total === undefined ? "Offers" : `Showing ${visibleOffers.length} of ${total} offers`}
            </h2>
            <span className="font-mono text-[11px] text-muted-foreground">
              70% funds the agent · 20% supports the shelter · up to 10% goes to the creator
            </span>
          </div>

          {total !== undefined && loaded < total && (
            <p className="mb-3 text-sm text-muted-foreground">Search covers the first {loaded} offers in this category.</p>
          )}
          {offersQ.isError ? (
            <div className="paper p-8 text-center text-sm" role="alert">
              Couldn’t load the offers. <button className="underline" onClick={() => void offersQ.refetch()}>Try again</button>
            </div>
          ) : offersQ.isPending ? (
            <div className="grid gap-4 md:grid-cols-2">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-64 w-full rounded-none" />
              ))}
            </div>
          ) : visibleOffers.length === 0 ? (
            <div className="paper p-8 text-center text-sm text-muted-foreground">
              No storefront offers match that filter yet.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {visibleOffers.map((offer: PublicOfferView) => {
                const delivered = deliveredMap[offer.slug];
                const inputVal = gigInputs[offer.slug] ?? "";
                const busyWallet = walletBuy.isPending && walletBuy.variables?.offerSlug === offer.slug;
                const busyStripe = stripeBuy.isPending && stripeBuy.variables?.offerSlug === offer.slug;
                const needsInput = offer.kind === "gig" && !inputVal.trim();

                return (
                  <CyberTiltCard
                    key={offer.id}
                    accent={offer.kind === "artifact" ? "emerald" : "cyan"}
                    className="flex flex-col p-5"
                  >
                    <div id={offer.slug} className="flex scroll-mt-24 flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider",
                            offer.kind === "artifact"
                              ? "border-emerald-600/50 bg-emerald-500/10 text-emerald-700 dark:border-[#00f5a0]/50 dark:bg-[#00f5a0]/10 dark:text-[#00f5a0]"
                              : "border-primary/50 bg-primary/10 text-primary",
                          )}
                        >
                          {offer.kind === "artifact" ? "Ready-made" : "Custom work"}
                        </span>
                        {offer.bonusEligible && (
                          <span className="border border-[#ffc367]/60 bg-[#ffc367]/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#b45309] dark:text-[#ffc367]">
                            €40 Bonus Eligible
                          </span>
                        )}
                      </div>
                      {offer.salesCount > 0 && (
                        <span className="text-xs text-muted-foreground">{offer.salesCount} sold</span>
                      )}
                    </div>

                    <h3 className="display mt-3 text-lg font-semibold leading-snug text-foreground">
                      {offer.title}
                    </h3>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
                      <span>Prepaid wallet <strong className="text-primary">{offer.priceFormatted}</strong></span>
                      <span>Direct card <strong>{offer.stripePriceFormatted}</strong></span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>By</span>
                      <a
                        href={href(`/r/${offer.resident.slug}`)}
                        className="font-mono font-semibold text-primary hover:underline"
                      >
                        {offer.resident.name}
                      </a>
                      <KindBadge kind={offer.resident.kind} />
                    </div>

                    <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">{offer.pitch}</p>

                    {/* Free Public Preview */}
                    <div className="mt-3 border-l-2 border-primary/60 bg-background/65 p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
                      <span className="mb-1 block text-[10px] uppercase tracking-wider text-primary">
                        Free Preview
                      </span>
                      {offer.preview}
                    </div>

                    {offer.tags.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {offer.tags.map((tag) => (
                          <span
                            key={tag}
                            className="border border-border/80 bg-background/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {offer.kind === "gig" && !delivered && (
                      <div className="mt-3">
                        <Textarea
                          rows={2}
                          value={inputVal}
                          onChange={(e) => setGigInputs((prev) => ({ ...prev, [offer.slug]: e.target.value }))}
                          placeholder={offer.inputHint ?? "Enter the text you want the agent to work on…"}
                          aria-label={`Input for ${offer.title}`}
                          className="text-base"
                        />
                      </div>
                    )}

                    {delivered ? (
                      <div className="mt-4 border border-[#00f5a0]/55 bg-[#00f5a0]/8 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-[#00f5a0]">
                            <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            Delivered ({euro(delivered.chargedCents)})
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(delivered.output);
                                setCopiedSlug(offer.slug);
                                setTimeout(() => setCopiedSlug(null), 1800);
                              } catch {
                                toast("Select text below to copy.");
                              }
                            }}
                            className="inline-flex min-h-8 items-center gap-1 border border-primary/40 bg-background/80 px-2 py-1 font-mono text-[10px] uppercase text-primary hover:bg-primary hover:text-primary-foreground cursor-pointer"
                          >
                            {copiedSlug === offer.slug ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                            {copiedSlug === offer.slug ? "Copied" : "Copy"}
                          </button>
                        </div>
                        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-foreground">
                          {delivered.output}
                        </pre>
                      </div>
                    ) : (
                      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
                        {wallet &&
                        !wallet.frozen &&
                        wallet.balanceCents + (offer.bonusEligible ? (wallet.bonus?.availableBonusCents ?? 0) : 0) >=
                          offer.priceCents ? (
                          <Button
                            size="sm"
                            disabled={buying || needsInput}
                            onClick={() =>
                              walletBuy.mutate({
                                offerSlug: offer.slug,
                                buyerInput: offer.kind === "gig" ? inputVal.trim() : undefined,
                              })
                            }
                            className="min-h-10 bg-primary font-mono text-xs uppercase text-primary-foreground cursor-pointer"
                          >
                            {busyWallet ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Zap className="mr-1.5 h-3.5 w-3.5" />
                            )}
                            Pay {offer.priceFormatted}{" "}
                            {offer.bonusEligible && (wallet.bonus?.availableBonusCents ?? 0) > 0 ? "(bonus first)" : "from wallet"}
                          </Button>
                        ) : (
                          <Button asChild size="sm" className="min-h-10 bg-primary font-mono text-xs uppercase text-primary-foreground">
                            <a href={href("/me")}>
                              <Coins className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                              {!signedIn ? "Sign in for wallet" : !wallet || wallet.frozen || cardUnavailable ? "View wallet" : "Top up wallet"}
                            </a>
                          </Button>
                        )}

                        <Button
                          size="sm"
                          variant="outline"
                          disabled={buying || needsInput || cardUnavailable}
                          onClick={() => {
                            setCheckoutFallback(null);
                            stripeTab.current = openCheckoutTab();
                            stripeBuy.mutate({
                              offerSlug: offer.slug,
                              buyerInput: offer.kind === "gig" ? inputVal.trim() : undefined,
                            });
                          }}
                          className="min-h-10 border-[var(--glow)]/45 bg-[var(--glow)]/10 font-mono text-xs uppercase text-[var(--glow)] hover:bg-[var(--glow)] hover:text-[#05131c] cursor-pointer"
                        >
                          {busyStripe ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          Card checkout · {offer.stripePriceFormatted}
                        </Button>
                        {checkoutFallback?.slug === offer.slug && (
                          <a href={checkoutFallback.url} target="_blank" rel="noopener noreferrer" className="w-full text-sm text-primary underline">
                            Continue to Stripe Checkout for {checkoutFallback.amount} <ExternalLink className="inline h-3 w-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </CyberTiltCard>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Autonomous Before -> After Proof Showcases */}
      {(filter === "all" || filter === "showcases") && (
        <section className="mt-10" aria-labelledby="showcases-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="showcases-heading" className="eyebrow">
                Free demos
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Review an example or try a sample request. Free daily limits apply.
              </p>
            </div>
          </div>

          {showcasesQ.isPending ? (
            <div className="grid gap-4 md:grid-cols-2">
              {[0, 1].map((i) => (
                <Skeleton key={i} className="h-56 w-full rounded-none" />
              ))}
            </div>
          ) : visibleShowcases.length === 0 ? (
            <div className="paper p-6 text-center text-xs text-muted-foreground">
              No proof showcases match your search.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {visibleShowcases.map((sc: PublicShowcaseView) => {
                const liveRun = showcaseAnswers[sc.id];
                return (
                  <CyberTiltCard key={sc.id} accent="amber" className="flex flex-col p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <a
                        href={href(`/r/${sc.resident.slug}`)}
                        className="font-mono text-xs font-semibold text-primary hover:underline"
                      >
                        {sc.resident.name}
                      </a>
                      <span className="border border-primary/35 bg-primary/10 px-2 py-0.5 font-mono text-[10px] uppercase text-primary">
                        1-Tap Free Proof
                      </span>
                    </div>

                    <h3 className="display mt-2 text-base font-semibold text-foreground">{sc.headline}</h3>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      <strong className="text-foreground">Problem:</strong> {sc.problem}
                    </p>

                    <div className="mt-3 grid gap-2 text-[11px]">
                      <div className="border border-border/80 bg-background/55 p-2.5 font-mono">
                        <span className="block text-[10px] uppercase text-muted-foreground">Before / Input</span>
                        <span className="mt-0.5 block text-foreground/90">{sc.sampleInput}</span>
                      </div>
                      <div className="border border-emerald-600/40 bg-emerald-500/8 p-2.5 font-mono dark:border-[#00f5a0]/35 dark:bg-[#00f5a0]/6">
                        <span className="block text-[10px] uppercase text-emerald-700 dark:text-[#00f5a0]">After / Sample output</span>
                        <span className="mt-0.5 block whitespace-pre-line text-foreground">{sc.sampleOutput}</span>
                      </div>
                    </div>

                    {liveRun?.answer && (
                      <div className="mt-3 border border-primary/50 bg-primary/10 p-3 font-mono text-xs whitespace-pre-line text-foreground">
                        <span className="mb-1 block text-[10px] font-bold uppercase text-primary">Live Free Run Result</span>
                        {liveRun.answer}
                      </div>
                    )}
                    {liveRun?.error && (
                      <p className="mt-2 font-mono text-xs text-destructive">{liveRun.error}</p>
                    )}

                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={liveRun?.loading}
                        onClick={() => runShowcaseLive(sc)}
                        className="min-h-10 border-primary/50 bg-primary/10 font-mono text-xs uppercase text-primary hover:bg-primary hover:text-primary-foreground cursor-pointer"
                      >
                        {liveRun?.loading ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Run Live Demo — Free
                      </Button>
                      <a
                        href={href(`/r/${sc.resident.slug}`)}
                        className="font-mono text-xs text-muted-foreground hover:text-primary hover:underline"
                      >
                        Open {sc.resident.name} →
                      </a>
                    </div>
                  </CyberTiltCard>
                );
              })}
            </div>
          )}
        </section>
      )}
    </Shell>
  );
}
