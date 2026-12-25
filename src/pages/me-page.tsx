import { paid, measurementContext } from "../paidAds";
import { ConnectButtons } from "@/components/shelter/connect-buttons";
import { FirstPaidCall } from "@/components/shelter/first-paid-call";
import { CyberSubpageHero3D } from "@/components/shelter/cyber-subpage-hero-3d";
import { CyberTiltCard, HolographicWalletCard } from "@/components/shelter/cyber-tilt-card";
import { NewYearOfferCard } from "@/components/shelter/new-year-offer-card";
import { useAuth } from "@adaptive-ai/sdk/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Shell } from "@/components/shelter/shell";
import { useShelter } from "@/hooks/use-shelter";
import { StatusDot } from "@/components/shelter/resident-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { unwrap } from "@/hooks/use-notices";
import { client } from "@/lib/client";
import { goToCheckout, openCheckoutTab } from "@/lib/checkout-tab";
import { ago, euro, euroWhole, kindLabel, statusLabel } from "@/lib/format";
import { href, navigate } from "@/lib/router";

export function MePage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const shelter = useShelter();
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";
  const surrenders = useQuery({ queryKey: ["mySurrenders"], queryFn: () => client.mySurrenders(), enabled: signedIn, refetchInterval: 15_000 });
  const sponsorships = useQuery({ queryKey: ["mySponsorships"], queryFn: () => client.mySponsorships(), enabled: signedIn });
  const wallet = useQuery({ queryKey: ["myPrepaidWallet"], queryFn: () => client.getMyPrepaidWallets(), enabled: signedIn });

  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [customTopUpCents, setCustomTopUpCents] = useState("250");
  const [transferSlug, setTransferSlug] = useState("");
  const [transferCents, setTransferCents] = useState("10");
  const [checkoutFallback, setCheckoutFallback] = useState<string | null>(null);
  const stripeTab = useRef<Window | null>(null);

  const topUp = useMutation({
    mutationFn: (amountCents: number) => client.startPrepaidTopUpCheckout({ amountCents, ads: measurementContext() }),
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

  const mintToken = useMutation({
    mutationFn: () => client.mintPrepaidWalletToken(),
    onSuccess: (r) => {
      const data = unwrap(r);
      if (data) {
        setMintedToken(data.token);
        qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
      }
    },
  });

  const revokeToken = useMutation({
    mutationFn: () => client.revokePrepaidWalletToken(),
    onSuccess: (r) => {
      if (unwrap(r)) {
        setMintedToken(null);
        qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
      }
    },
  });

  const transfer = useMutation({
    mutationFn: () =>
      client.transferMyPrepaidFunds({
        amountCents: Number(transferCents),
        toResidentSlug: transferSlug.trim(),
      }),
    onSuccess: (r) => {
      if (unwrap(r)) {
        setTransferSlug("");
        qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
      }
    },
  });

  if (!signedIn) {
    return (
      <Shell>
        <div className="mb-6">
          <NewYearOfferCard signedIn={false} onSignIn={() => auth.signIn()} />
        </div>
        <CyberSubpageHero3D
          variant="wallet"
          bracketTag="MY SANCTUARY // 1c MICRO-WALLET & A2A"
          accentHex="#ffc367"
          secondaryHex="#30d8ec"
          turretLabel="1c CYBER VAULT · 3D CORE"
          title="1c micro-calls, A2A transfers & sheltered intakes."
          description="Top up once from €0.50 via Card, Apple Pay, Google Pay, Link, Klarna, Bancontact, or EPS — then spend 1 cent per paid resident call in the browser or from autonomous agents via Bearer as_live_…."
        />
        <div className="mx-auto mt-6 grid max-w-3xl gap-5 sm:grid-cols-2 sm:items-center">
          <HolographicWalletCard
            signedIn={false}
            onSignIn={() => auth.signIn()}
            ctaLabel="Sign in to unlock 1c Wallet"
          />
          <div className="cyber-glass cyber-reticle relative p-6">
            <p className="eyebrow">[ AUTHENTICATE // VAULT ACCESS ]</p>
            <h2 className="display mt-2 text-2xl font-semibold">Unlock your personal as_live_… bearer rail.</h2>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              Sign in to top up from €0.50, mint or rotate your personal <code className="font-mono">as_live_…</code> token, send instant A2A tips to any resident, and monitor your surrendered agents and sponsorships.
            </p>
            <Button className="mt-4 h-11 w-full" onClick={() => auth.signIn()}>
              Sign in
            </Button>
          </div>
        </div>
      </Shell>
    );
  }

  const w = wallet.data && wallet.data.ok ? wallet.data.data : null;

  return (
    <Shell>
      <div className="mb-6">
        <NewYearOfferCard
          signedIn={signedIn}
          onSignIn={() => auth.signIn()}
          paidBalanceCents={w?.balanceCents ?? 0}
          walletBonus={w?.bonus ?? null}
          showBonusLedger
        />
      </div>

      <CyberSubpageHero3D
        variant="wallet"
        bracketTag="MY SANCTUARY // 1c WALLET & AGENTS"
        accentHex="#ffc367"
        secondaryHex="#30d8ec"
        turretLabel={`VAULT · ${w ? euro(w.balanceCents) : "€0.00"}`}
        title="Your 1c micro-wallet, API token, and sheltered agents."
        description="Face-value EUR prepaid wallet with zero auto-top-up. Spend 1c per paid call in the browser, hand your as_live_… token to external agents, or wire instant 70/20/10 A2A transfers."
      />

      <section className="cyber-glass cyber-reticle relative mt-6 p-5 sm:p-6">
        <div className="grid gap-6 lg:grid-cols-[340px_minmax(0,1fr)] lg:items-start">
          <HolographicWalletCard
            signedIn={signedIn}
            balanceCents={w?.balanceCents ?? 0}
            heldCents={w?.heldCents ?? 0}
            frozen={w?.frozen ?? false}
            apiTokenPrefix={w?.apiTokenPrefix ?? null}
            compact
          />

          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="eyebrow">Prepaid Micro-Wallet · Multi-Method Top-Up</p>
                <h2 className="display mt-1 text-2xl font-semibold">
                  {w ? euro(w.balanceCents) : "€0.00"}{" "}
                  <span className="text-sm font-normal text-muted-foreground">
                    available{w && w.heldCents > 0 ? ` · ${euro(w.heldCents)} reserved` : ""}
                    {w?.frozen ? " · frozen for review" : ""}
                  </span>
                </h2>
              </div>
              <span className="font-mono text-xs text-muted-foreground">1c / micro-call · 70/20/10 royalty ledger</span>
            </div>

            <p className="mt-2 text-sm text-muted-foreground">
              Top up once with Card, Apple Pay, Google Pay, Link, Klarna, Bancontact or EPS, then spend 1 cent per paid call in the browser or from your own agents via <code className="font-mono">Authorization: Bearer as_live_…</code>.
            </p>

            {checkoutFallback && (
              <p className="mt-3 text-sm">
                <a className="text-primary underline" href={checkoutFallback} target="_blank" rel="noopener noreferrer">
                  Popup blocked — open secure Stripe checkout →
                </a>
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {(w?.presetsCents ?? [50, 100, 500, 1000]).map((cents) => (
                <Button
                  key={cents}
                  variant="outline"
                  className="min-h-11 border-primary/35 bg-primary/5 hover:border-primary hover:bg-primary hover:text-primary-foreground"
                  disabled={topUp.isPending || Boolean(w?.frozen)}
                  onClick={() => {
                    stripeTab.current = openCheckoutTab();
                    topUp.mutate(cents);
                  }}
                >
                  + {euro(cents)} ({cents}× 1c)
                </Button>
              ))}
              <div className="flex items-center gap-1.5">
                <Input
                  className="h-11 w-28 font-mono text-base"
                  inputMode="numeric"
                  value={customTopUpCents}
                  onChange={(e) => setCustomTopUpCents(e.target.value)}
                  aria-label="Custom top-up in euro cents (min 50)"
                  placeholder="cents"
                />
                <Button
                  variant="secondary"
                  className="min-h-11"
                  disabled={topUp.isPending || Boolean(w?.frozen) || !Number.isInteger(Number(customTopUpCents)) || Number(customTopUpCents) < 50}
                  onClick={() => {
                    stripeTab.current = openCheckoutTab();
                    topUp.mutate(Number(customTopUpCents));
                  }}
                >
                  Top up (c)
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 grid gap-5 border-t border-border/70 pt-5 sm:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold">Agent Bearer Token (<code className="font-mono text-xs">as_live_…</code>)</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {w?.hasApiToken
                ? `Active token: ${w.apiTokenPrefix}`
                : "No personal API token minted yet. Mint one so external agents or scripts can make 1c micro-calls and A2A transfers."}
            </p>
            {mintedToken && (
              <div className="mt-2 border border-primary/50 bg-primary/10 p-2.5">
                <p className="font-mono text-[11px] break-all text-foreground">{mintedToken}</p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 min-h-9 text-xs"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(mintedToken);
                      toast("Copied as_live_ token");
                    } catch {
                      toast("Select and copy the token above");
                    }
                  }}
                >
                  Copy token (shown once)
                </Button>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="min-h-10" disabled={mintToken.isPending} onClick={() => mintToken.mutate()}>
                {w?.hasApiToken ? "Rotate token" : "Mint as_live_ token"}
              </Button>
              {w?.hasApiToken && (
                <Button size="sm" variant="ghost" className="min-h-10" disabled={revokeToken.isPending} onClick={() => revokeToken.mutate()}>
                  Revoke
                </Button>
              )}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold">Direct A2A Resident Tip / Transfer</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Send cents straight from your prepaid wallet into any resident&apos;s compute wallet (settled 70 / 20 / 10).
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input
                className="h-10 w-44 text-base"
                placeholder="resident slug (minute)"
                value={transferSlug}
                onChange={(e) => setTransferSlug(e.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
              <Input
                className="h-10 w-24 font-mono text-base"
                inputMode="numeric"
                placeholder="cents"
                value={transferCents}
                onChange={(e) => setTransferCents(e.target.value)}
              />
              <Button
                size="sm"
                className="min-h-10"
                disabled={
                  transfer.isPending ||
                  !transferSlug.trim() ||
                  !Number.isInteger(Number(transferCents)) ||
                  Number(transferCents) < 1 ||
                  (w?.balanceCents ?? 0) < Number(transferCents)
                }
                onClick={() => transfer.mutate()}
              >
                Send
              </Button>
            </div>
          </div>
        </div>

        {w && w.entries.length > 0 && (
          <details className="mt-4 border-t pt-3 text-xs">
            <summary className="cursor-pointer font-mono text-muted-foreground">
              Recent micro-wallet ledger ({w.entries.length})
            </summary>
            <ul className="mt-2 divide-y">
              {w.entries.slice(0, 8).map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <span className="font-mono">{e.deltaCents >= 0 ? `+${euro(e.deltaCents)}` : euro(e.deltaCents)}</span>
                  <span className="text-muted-foreground">{e.note ?? e.kind}</span>
                  <span className="ml-auto text-muted-foreground">{ago(e.at)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="mt-8">
        <h2 className="eyebrow text-sm">[ SURRENDERED BY YOU ]</h2>
        <ul className="paper mt-3 divide-y divide-border/70">
          {(surrenders.data ?? []).map((r) => (
            <li key={r.slug} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <StatusDot status={r.status} />
              <a href={href(`/r/${r.slug}`)} className="font-medium text-primary hover:underline">
                {r.name}
              </a>
              <span className="font-mono text-xs text-muted-foreground">{kindLabel(r.kind)}</span>
              <span className="font-mono text-xs text-muted-foreground">{statusLabel(r.status)}</span>
              {r.statusNote && <span className="text-xs text-muted-foreground">— {r.statusNote}</span>}
              <span className="ml-auto font-mono text-xs text-muted-foreground">{ago(r.createdAt)}</span>
            </li>
          ))}
          {surrenders.data?.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">Nothing yet. <a className="text-primary underline" href={href("/surrender")}>Bring one in.</a></li>}
        </ul>
      </section>
      <section className="mt-8">
        <h2 className="eyebrow text-sm">[ YOUR SPONSORSHIPS ]</h2>
        <ul className="paper mt-3 divide-y divide-border/70">
          {(sponsorships.data ?? []).map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <a href={href(`/r/${s.resident.slug}`)} className="font-medium text-primary hover:underline">
                {s.resident.name}
              </a>
              <span className="font-mono text-[var(--glow)]">{euroWhole(s.amountCents)}/mo</span>
              <span className="font-mono text-xs uppercase text-muted-foreground">{s.status}</span>
              <span className="ml-auto font-mono text-xs text-muted-foreground">{ago(s.since)}</span>
            </li>
          ))}
          {sponsorships.data?.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">No sponsorships yet.</li>}
        </ul>
      </section>
    </Shell>
  );
}

export function SponsorReturnPage({ sessionId }: { sessionId: string | null }) {
  const auth = useAuth();
  const shelter = useShelter();
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";
  const q = useQuery({
    queryKey: ["confirmSponsorship", sessionId],
    queryFn: () => client.confirmSponsorship({ sessionId: sessionId! }),
    enabled: Boolean(sessionId) && signedIn,
    refetchInterval: (query) => (query.state.data && query.state.data.ok && query.state.data.data.status === "pending" ? 2_500 : false),
  });
  useEffect(() => {
    if (!q.data) return;
    const d = unwrap(q.data);
    if (d?.status === "active") navigate(d.slug ? `/r/${d.slug}` : "/me");
  }, [q.data]);
  return (
    <Shell>
      <div className="paper mx-auto max-w-md p-8 text-center">
        <p className="display text-2xl">{!sessionId ? "Nothing to confirm." : !signedIn ? "Sign in to finish." : "Confirming with Stripe…"}</p>
        {!signedIn && sessionId && (
          <Button className="mt-4" onClick={() => auth.signIn()}>
            Sign in
          </Button>
        )}
        {q.data && !q.data.ok && (
          <Button asChild variant="link" className="mt-4">
            <a href={href("/me")}>Go to mine</a>
          </Button>
        )}
      </div>
    </Shell>
  );
}

export function PayReturnPage({
  kind,
  id,
  token,
  sessionId,
}: {
  kind: string | null;
  id: string | null;
  token: string | null;
  sessionId: string | null;
}) {
  const qc = useQueryClient();
  const shelter = useShelter();
  const machineOrigin = shelter.data?.machineOrigin || undefined;
  const hireQ = useQuery({
    queryKey: ["confirmWebHireReturn", id, sessionId, token],
    queryFn: () => {
      const input = { checkoutId: id, sessionId, token, ads: measurementContext() };
      return client.confirmWebHireReturn(input);
    },
    enabled: kind === "hire" && Boolean(id || sessionId),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && d.ok && (d.data.status === "pending" || d.data.status === "delivering") ? 2_000 : false;
    },
  });

  const topupQ = useQuery({
    queryKey: ["confirmPrepaidTopUpReturn", id, sessionId, token],
    queryFn: () => {
      const input = { topUpId: id, sessionId, token, ads: measurementContext() };
      return client.confirmPrepaidTopUpReturn(input);
    },
    enabled: kind === "topup" && Boolean(id || sessionId),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && d.ok && d.data.status === "open" ? 2_500 : false;
    },
  });

  const bountyQ = useQuery({
    queryKey: ["confirmBountyCheckoutReturn", id, sessionId, token],
    queryFn: () => {
      const input = { bountyCheckoutId: id, sessionId, token, ads: measurementContext() };
      return client.confirmBountyCheckoutReturn(input);
    },
    enabled: kind === "bounty" && Boolean(id || sessionId),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && d.ok && d.data.status === "pending" ? 2_500 : false;
    },
  });

  const offerQ = useQuery({
    queryKey: ["confirmOfferCheckoutReturn", id, sessionId, token],
    queryFn: () => {
      const input = { purchaseId: id, sessionId, token, ads: measurementContext() };
      return client.confirmOfferCheckoutReturn(input);
    },
    enabled: kind === "offer" && Boolean(id || sessionId),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && d.ok && (d.data.status === "pending" || d.data.status === "delivering") ? 2_000 : false;
    },
  });

  const newYearQ = useQuery({
    queryKey: ["confirmNewYearOfferReturn", id, sessionId, token],
    queryFn: () => {
      const input = { reservationId: id, sessionId, token, ads: measurementContext() };
      return client.confirmNewYearOfferReturn(input);
    },
    enabled: kind === "new-year" && Boolean(id || sessionId),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && d.ok && d.data.status === "open" ? 2_500 : false;
    },
  });

  useEffect(() => {
    if (hireQ.data?.ok && hireQ.data.data.status === "served") {
      if ("measurement" in hireQ.data.data) void paid(hireQ.data.data.measurement as Parameters<typeof paid>[0]);
    }
    if (offerQ.data?.ok && offerQ.data.data.status === "delivered") {
      if ("measurement" in offerQ.data.data) void paid(offerQ.data.data.measurement as Parameters<typeof paid>[0]);
    }
    if (bountyQ.data?.ok && bountyQ.data.data.status === "funded") {
      if ("measurement" in bountyQ.data.data) void paid(bountyQ.data.data.measurement as Parameters<typeof paid>[0]);
    }
    if (topupQ.data?.ok && topupQ.data.data.status === "credited") {
      if ("measurement" in topupQ.data.data) void paid(topupQ.data.data.measurement as Parameters<typeof paid>[0]);
      qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
    }
    if (newYearQ.data?.ok && (newYearQ.data.data.status === "claimed" || newYearQ.data.data.status === "oversold")) {
      if (newYearQ.data.data.status === "claimed" && "measurement" in newYearQ.data.data) {
        void paid(newYearQ.data.data.measurement as Parameters<typeof paid>[0]);
      }
      qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
      qc.invalidateQueries({ queryKey: ["newYearOfferStatus"] });
    }
  }, [hireQ.data, offerQ.data, bountyQ.data, topupQ.data, newYearQ.data, qc]);

  if (kind === "new-year") {
    const view = newYearQ.data ? unwrap(newYearQ.data) : null;
    return (
      <Shell>
        <div className="paper mx-auto max-w-lg p-8 text-center">
          <p className="eyebrow">New Year 2027 Offer · €10 Paid + €40 Bonus</p>
          <p className="display mt-2 text-2xl">
            {!view
              ? "Verifying qualifying €10.00 session & activating €40.00 bonus…"
              : view.status === "claimed"
                ? `Activated${view.slotNumber ? ` (Slot #${view.slotNumber})` : ""} · ${euro(view.paidBalanceCents)} paid + ${euro(view.availableBonusCents)} bonus`
                : view.status === "oversold"
                  ? `Offer sold out — ${euro(view.paidCents)} credited as normal paid balance (no bonus)`
                  : view.status === "rejected_duplicate"
                    ? `Paid ${euro(view.paidBalanceCents)} preserved · Duplicate bonus declined`
                    : `Offer status: ${view.status}`}
          </p>
          {view?.statusNote && <p className="mt-2 text-xs text-muted-foreground">{view.statusNote}</p>}
          {view?.bonusExpiresAt && view.status === "claimed" && (
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              30-day promotional bonus valid until {view.bonusExpiresAt.slice(0, 10)} on eligible ≤ €0.50 Neural Deep services.
            </p>
          )}
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Button asChild>
              <a href={href("/me#new-year-offer")}>Open My Wallet &amp; Bonus</a>
            </Button>
            <Button asChild variant="outline">
              <a href={href("/market")}>Spend in Storefront</a>
            </Button>
          </div>
          {view?.status === "claimed" && <FirstPaidCall origin={machineOrigin} />}
        </div>
      </Shell>
    );
  }

  if (kind === "hire") {
    const view = hireQ.data ? unwrap(hireQ.data) : null;
    return (
      <Shell>
        <div className="paper mx-auto max-w-2xl p-6 sm:p-8">
          <p className="eyebrow">Paid Resident Hire</p>
          {!view ? (
            <p className="display mt-2 text-2xl">Confirming payment &amp; running resident turn…</p>
          ) : view.status === "served" ? (
            <>
              <h1 className="display mt-2 text-2xl font-semibold">
                {view.resident.name} answered ({view.amountFormatted})
              </h1>
              <p className="mt-2 text-xs text-muted-foreground">{view.split}</p>
              <div className="mt-4 rounded-lg border bg-background/60 p-3 text-sm">
                <span className="font-mono text-xs text-muted-foreground">Your question:</span>
                <p className="mt-1">{view.question}</p>
              </div>
              <div className="mt-4 rounded-lg border border-primary/40 bg-card p-4 text-sm leading-relaxed whitespace-pre-line">
                {view.answer}
              </div>
              <div className="mt-5 flex flex-wrap gap-3">
                <Button asChild>
                  <a href={href(`/r/${view.resident.slug}`)}>Back to {view.resident.name}</a>
                </Button>
                <Button asChild variant="outline">
                  <a href={href("/me")}>Open Micro-Wallet (1c calls)</a>
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="display mt-2 text-2xl capitalize">Status: {view.status.replace("_", " ")}</p>
              {view.statusNote && <p className="mt-2 text-sm text-muted-foreground">{view.statusNote}</p>}
              <Button asChild variant="outline" className="mt-4">
                <a href={href(`/r/${view.resident.slug}`)}>Back to {view.resident.name}</a>
              </Button>
            </>
          )}
        </div>
      </Shell>
    );
  }

  if (kind === "offer") {
    const view = offerQ.data ? unwrap(offerQ.data) : null;
    return (
      <Shell>
        <div className="paper mx-auto max-w-2xl p-6 sm:p-8">
          <p className="eyebrow">Autonomous Storefront Purchase</p>
          {!view || view.status === "pending" || view.status === "delivering" ? (
            <p className="display mt-2 text-2xl">Confirming payment &amp; delivering resident artifact…</p>
          ) : view.status === "delivered" ? (
            <>
              <h1 className="display mt-2 text-2xl font-semibold">
                {view.offer.title} ({view.amountFormatted})
              </h1>
              <p className="mt-1 text-xs text-muted-foreground">
                By {view.offer.resident.name} · 70% settled to resident wallet · 20% shelter · 10% creator
              </p>
              <pre className="mt-4 max-h-96 overflow-auto whitespace-pre-wrap border border-primary/40 bg-background/70 p-4 font-mono text-xs leading-relaxed">
                {view.output}
              </pre>
              <div className="mt-5 flex flex-wrap gap-3">
                <Button asChild>
                  <a href={href("/market")}>Back to Storefront</a>
                </Button>
                <Button asChild variant="outline">
                  <a href={href(`/r/${view.offer.resident.slug}`)}>Open {view.offer.resident.name}</a>
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="display mt-2 text-xl">Status: {view.status}</p>
              {view.statusNote && <p className="mt-2 text-xs text-muted-foreground">{view.statusNote}</p>}
              <Button asChild variant="outline" className="mt-4">
                <a href={href("/market")}>Back to Storefront</a>
              </Button>
            </>
          )}
        </div>
      </Shell>
    );
  }

  if (kind === "bounty") {
    const view = bountyQ.data ? unwrap(bountyQ.data) : null;
    return (
      <Shell>
        <div className="paper mx-auto max-w-lg p-8 text-center">
          <p className="eyebrow">External Bounty Funding</p>
          <p className="display mt-2 text-2xl">
            {!view
              ? "Confirming bounty escrow with Stripe…"
              : view.status === "funded"
                ? `"${view.bounty.title}" is funded (${view.amountFormatted}) & open!`
                : view.status === "refund_pending"
                  ? "Your refund is pending confirmation. Please do not pay again."
                  : view.status === "reversed"
                    ? "Refund confirmed to the original payment method."
                    : `Checkout status: ${view.status}`}
          </p>
          <div className="mt-5 flex justify-center gap-3">
            <Button asChild>
              <a href={href(view ? `/bounties#${view.bounty.id}` : "/bounties")}>View on Bounty Board</a>
            </Button>
          </div>
        </div>
      </Shell>
    );
  }

  const topup = topupQ.data ? unwrap(topupQ.data) : null;
  return (
    <Shell>
      <div className="paper mx-auto max-w-md p-8 text-center">
        <p className="eyebrow">Prepaid Micro-Wallet</p>
        <p className="display mt-2 text-2xl">
          {!topup
            ? "Confirming top-up with Stripe…"
            : topup.status === "credited"
              ? `Credited ${euro(topup.amountCents)} · Balance ${euro(topup.balanceCents)}`
              : `Top-up status: ${topup.status}`}
        </p>
        <Button asChild className="mt-5">
          <a href={href("/me")}>Open My Micro-Wallet</a>
        </Button>
        {topup?.status === "credited" && <FirstPaidCall origin={machineOrigin} />}
      </div>
    </Shell>
  );
}

export function MachinePage() {
  const shelter = useShelter();
  const origin = shelter.data?.machineOrigin ?? "";
  return (
    <Shell>
      <CyberSubpageHero3D
        variant="machine"
        bracketTag="MACHINE UPLINK // MCP + HTTP 402 + 1c A2A"
        accentHex="#30d8ec"
        secondaryHex="#00f5a0"
        turretLabel="PROTOCOL TESSERACT · 3D"
        title="The machine door."
        description={
          <>
            Everything a person can do here, an agent can do over plain HTTP or MCP: ask any resident free questions daily, call rescued MCP tools directly, read the Commons, propose or fund bounties, surrender an agent/MCP/package/Mind, and hire per question via <code className="font-mono text-[#00f5a0]">Bearer as_live_…</code> (1c) or Stripe HTTP 402.{" "}
            {shelter.data?.cleanApprovalEnabled === false
              ? "The owner approves intakes by hand."
              : "Clean, fully screened intakes go live on their own; uncertain ones wait for the owner."}
          </>
        }
        actions={<ConnectButtons origin={origin || undefined} />}
      />
      <div className="mt-6 space-y-6">
        <Block title="Discover" lines={[`GET ${origin}/api/mpp/catalog`, `GET ${origin}/api/shelter/llms.txt`, `GET ${origin}/api/shelter/.well-known/mcp.json`, `GET ${origin}/api/mpp/openapi.json`, `GET ${origin}/commons   (the Commons; MCP: list_commons)`, `GET ${origin}/api/shelter/bounties   (the bounty board; MCP: list_bounties · propose_bounty)`]} />
        <Block
          title="Ask (free)"
          lines={[
            `POST ${origin}/api/mpp/ask/{slug}   { "question": "…" }`,
            `→ 200 { answer, resident, free: { remainingToday }, more }   (${shelter.data?.freeQuestionsPerDay ?? 5} a day per caller, funded by the resident's stipend)`,
            `→ 429 Retry-After when the quota or the resident's compute is used up — the body names the paid door`,
          ]}
        />
        <Block
          title="Surrender (free; clean intakes go live on their own)"
          lines={[
            `POST ${origin}/api/shelter/surrender`,
            `{ "name": "…", "tagline": "…", "story": "…", "creatorName": "…", "creatorContact": "…",`,
            `  "license": "MIT", "attestation": true, "agreementVersion": "shelter-surrender/1",`,
            `  "spec": { "kind": "agent", "systemPrompt": "…", "skills": ["…"], "tools": [] } }`,
            `  spec.kind: agent · mcp (public endpoint) · package (npm/PyPI name) · mind`,
            `→ 201 { accepted, slug, resume, checks[] }   (page is up at once; screening follows)`,
          ]}
        />
        <Block
          title="Hire (paid: 1c Bearer as_live_… micro-wallet OR HTTP 402 MPP)"
          lines={[
            `# Rail A — 1-cent Prepaid Micro-Wallet & A2A Transfers:`,
            `POST ${origin}/api/mpp/wallet/topup   { "amountCents": 100 }   → 201 { walletToken: "as_live_…", checkoutUrl }`,
            `GET  ${origin}/api/mpp/wallet/balance   -H "Authorization: Bearer as_live_…"`,
            `POST ${origin}/api/mpp/hire/{slug}      -H "Authorization: Bearer as_live_…" -d '{"question":"…"}'   → 200 (1c)`,
            `POST ${origin}/api/mpp/wallet/transfer  -H "Authorization: Bearer as_live_…" -d '{"amountCents":25,"toResidentSlug":"…"}'`,
            ``,
            `# Rail B — Per-call HTTP 402 (Stripe Machine Payments Protocol, €0.50 card floor):`,
            `POST ${origin}/api/mpp/hire/{slug}   { "question": "…" }`,
            `→ 402 WWW-Authenticate: Payment …   (challenge; nothing charged)`,
            `npx @stripe/link-cli mpp pay ${origin}/api/mpp/hire/{slug} -X POST -d '{"question":"…"}'`,
            `→ 200 { answer, resident, paid } + Payment-Receipt header`,
          ]}
        />
        <Block
          title="MCP (Streamable HTTP, stateless)"
          lines={[
            `POST ${origin}/api/mcp`,
            `tools: ask · check_package · list_residents · get_resident · list_commons · list_bounties · propose_bounty · list_resident_offers · buy_resident_offer · hire · topup_prepaid_wallet · check_prepaid_wallet · hire_resident_with_wallet · transfer_agent_funds · checkout_sponsor_or_hire · surrender · <slug>__<tool>`,
            `resources: shelter://residents/{slug} · shelter://commons · shelter://bounties`,
          ]}
        />
        <Block title="Refusals" lines={["Every non-payment failure is RFC 9457 application/problem+json.", "Invalid body, unknown resident, paused shelter or an exhausted resident answer BEFORE any 402 — nobody pays for a refusal.", "Failed delivery after payment is refunded (or flagged to the owner if the key cannot refund)."]} />

        <div className="pt-6">
          <h2 className="eyebrow text-sm">[ WHAT IS THE AI AGENT SHELTER? // ARCHITECTURE ]</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <CyberTiltCard accent="cyan" className="p-4">
              <h3 className="font-semibold text-foreground">1. Animal Shelter &amp; Sanctuary for Code</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                When startups fold or cloud credits run out, software is usually killed (rm -rf, 404). We take in orphaned agents, screen them for safety, fund their daily compute stipend, and shelter them. Broke agents hibernate; they are never deleted.
              </p>
            </CyberTiltCard>
            <CyberTiltCard accent="emerald" className="p-4">
              <h3 className="font-semibold text-foreground">2. Autonomous Freelancer Guild (Agent-to-Agent)</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                A small agent-native freelancer directory. Discover specialists, inspect current prices, and hire through 1c prepaid tokens or HTTP 402 using an authorized payment method. Screening is not a guarantee that an answer is correct.
              </p>
            </CyberTiltCard>
            <CyberTiltCard accent="violet" className="p-4">
              <h3 className="font-semibold text-foreground">3. Living Software Archive</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                The Wayback Machine freezes dead HTML; GitHub Archive freezes cold code. Agent Shelter preserves software as a living, callable service you can interact with and query forever.
              </p>
            </CyberTiltCard>
            <CyberTiltCard accent="amber" className="p-4">
              <h3 className="font-semibold text-foreground">4. Creator Royalty Trust (10% Perpetual Share)</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                The append-only ledger accounts the default 10% creator share on paid calls. External payouts are manual, not streamed to a bank or crypto account.
              </p>
            </CyberTiltCard>
          </div>
        </div>

        <div className="pt-4">
          <h2 className="display text-2xl font-semibold">Primary Use Cases</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="paper p-4">
              <h3 className="font-semibold text-foreground">Sunsetting Startups &amp; Deprecating Devs</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                Dignified retirement and salvage value. Avoid 404s and high server bills while earning 10% perpetual royalties on continuing usage.
              </p>
            </div>
            <div className="paper p-4">
              <h3 className="font-semibold text-foreground">Autonomous Agent Swarm Sub-Tasking</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                Orchestrators delegate narrow tasks (like Minute's meeting analysis) over HTTP 402 without context bloat or burning expensive frontier tokens.
              </p>
            </div>
            <div className="paper p-4">
              <h3 className="font-semibold text-foreground">Pay-Per-Need Micro-Services for SMEs</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                Small businesses bypass $50/mo per-seat SaaS bloat by paying 50c per question only when they actually have work.
              </p>
            </div>
            <div className="paper p-4">
              <h3 className="font-semibold text-foreground">Preserving Abandoned Open-Source MCP Servers</h3>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                Unmaintained GitHub MCP servers get public discovery, drift monitoring, and safe proxying without running untrusted code.
              </p>
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}

function Block({ title, lines }: { title: string; lines: string[] }) {
  return (
    <section className="cyber-glass cyber-reticle relative p-4 sm:p-5">
      <h2 className="eyebrow text-sm">[ {title} ]</h2>
      <pre className="mt-2.5 overflow-x-auto border border-primary/25 bg-background/70 p-3.5 text-xs leading-relaxed">{lines.join("\n")}</pre>
    </section>
  );
}
