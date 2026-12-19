import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Clock, Coins, ExternalLink, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { unwrap } from "@/hooks/use-notices";
import { goToCheckout, openCheckoutTab } from "@/lib/checkout-tab";
import { client } from "@/lib/client";
import { ago, euro } from "@/lib/format";
import type { WalletBonusSummary } from "@/lib/new-year-offer-contract";
import { href } from "@/lib/router";
import { measurementContext } from "@/paidAds";

type Props = {
  signedIn: boolean;
  onSignIn: () => void;
  paidBalanceCents?: number | null;
  walletBonus?: WalletBonusSummary | null;
  showBonusLedger?: boolean;
};

export function NewYearOfferCard({
  signedIn,
  onSignIn,
  paidBalanceCents,
  walletBonus,
  showBonusLedger = false,
}: Props) {
  const qc = useQueryClient();
  const stripeTab = useRef<Window | null>(null);
  const [checkoutFallback, setCheckoutFallback] = useState<string | null>(null);

  const offerQ = useQuery({
    queryKey: ["newYearOfferStatus"],
    queryFn: () => client.getNewYearOffer(),
    refetchInterval: 20_000,
  });

  const claim = useMutation({
    mutationFn: () => client.startNewYearOffer({ ads: measurementContext() }),
    onSuccess: (res) => {
      const data = unwrap(res);
      const tab = stripeTab.current;
      stripeTab.current = null;
      qc.invalidateQueries({ queryKey: ["newYearOfferStatus"] });
      qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
      if (data) {
        if (!goToCheckout(tab, data.checkoutUrl)) {
          setCheckoutFallback(data.checkoutUrl);
        }
      } else {
        tab?.close();
      }
    },
    onError: () => {
      stripeTab.current?.close();
      stripeTab.current = null;
    },
  });

  const status = offerQ.data;

  // Real deadline only: the countdown reads the offer's own closesAtUtc and
  // disappears once the offer is no longer open. It never resets.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const msLeft = status?.closesAtUtc ? Date.parse(status.closesAtUtc) - now : NaN;
  const timeLeft =
    status?.status === "open" && Number.isFinite(msLeft) && msLeft > 0
      ? msLeft >= 2 * 86_400_000
        ? `${Math.floor(msLeft / 86_400_000)} days left`
        : msLeft >= 3_600_000
          ? `${Math.floor(msLeft / 3_600_000)} hours left`
          : `${Math.max(1, Math.floor(msLeft / 60_000))} minutes left`
      : null;
  const remaining = status?.capacity.remainingSlots ?? null;
  const maxSlots = status?.capacity.maxSlots ?? 100;
  const usedSlots = status?.capacity.usedSlots ?? 0;
  const pctUsed = Math.min(100, Math.round((usedSlots / maxSlots) * 100));

  const alreadyClaimed = Boolean(
    walletBonus && (walletBonus.hasGrant || walletBonus.status === "active" || walletBonus.status === "exhausted" || walletBonus.status === "expired" || walletBonus.status === "revoked"),
  );
  const hasPendingCheckout = walletBonus?.status === "pending_checkout";
  const canStartOrResume =
    signedIn &&
    !alreadyClaimed &&
    status?.active !== false &&
    (walletBonus ? walletBonus.claimEligible : true);

  return (
    <section
      id="new-year-offer"
      aria-labelledby="new-year-offer-heading"
      className="cyber-glass cyber-reticle relative overflow-hidden scroll-mt-24 border border-[#ffc367]/65 bg-gradient-to-br from-card/95 via-card/90 to-[#ffc367]/[0.10] p-5 shadow-[0_0_32px_-12px_rgba(255,195,103,0.45)] sm:p-6"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-[#ffc367] via-[#00f5a0] to-[#30d8ec]"
      />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-wider">
            <span className="inline-flex items-center gap-1.5 border border-[#ffc367]/60 bg-[#ffc367]/15 px-2.5 py-0.5 font-bold text-[#b45309] dark:text-[#ffc367]">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              New Year 2027 Offer · First 100
            </span>
            <span className="inline-flex items-center gap-1 border border-primary/35 bg-primary/10 px-2 py-0.5 text-primary">
              <Clock className="h-3 w-3" aria-hidden="true" />
              {timeLeft ? `${timeLeft} · ` : ""}Ends Jan 7, 2027 · 23:59 Malta time
            </span>
          </div>

          <h2 id="new-year-offer-heading" className="display mt-2.5 text-2xl font-semibold sm:text-3xl">
            Pay <span className="text-primary">€10</span>, get{" "}
            <span className="text-[#b45309] dark:text-[#ffc367]">€50</span> to spend
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            <strong>€10.00</strong> paid balance that never expires, plus a <strong>€40.00</strong> bonus for{" "}
            <strong>30 days from activation</strong>, on Neural Deep services up to €0.50 a call in the Storefront and
            over MCP. One per customer.
          </p>
        </div>

        {/* Live Remaining Capacity Meter */}
        <div className="min-w-[210px] border border-border/80 bg-background/75 p-3.5 font-mono">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="uppercase tracking-wider text-muted-foreground">Remaining Slots</span>
            <span className="text-base font-bold text-foreground">
              {remaining !== null ? `${remaining} / ${maxSlots}` : "— / 100"}
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden bg-muted" role="progressbar" aria-valuenow={remaining ?? 0} aria-valuemin={0} aria-valuemax={maxSlots}>
            <div
              className="h-full bg-gradient-to-r from-[#00f5a0] to-[#ffc367] transition-all"
              style={{ width: `${Math.max(4, 100 - pctUsed)}%` }}
            />
          </div>
          <p className="mt-1.5 text-[10px] text-muted-foreground">
            {status
              ? `${status.capacity.claimedSlots} claimed${status.capacity.pendingSlots > 0 ? ` · ${status.capacity.pendingSlots} in checkout (not reserved)` : ""} · counted when payment succeeds`
              : "Checking live slot inventory…"}
          </p>
        </div>
      </div>

      {/* Separate Paid vs Bonus Balance Strip (when signed in) */}
      {signedIn && walletBonus && (
        <div className="mt-4 grid gap-2.5 border border-border/70 bg-background/60 p-3 font-mono text-xs sm:grid-cols-3">
          <div>
            <span className="block text-[10px] uppercase text-muted-foreground">Paid EUR Balance (Never Expires)</span>
            <strong className="mt-0.5 block text-base text-foreground">
              {typeof paidBalanceCents === "number" ? euro(paidBalanceCents) : "—"}
            </strong>
          </div>
          <div>
            <span className="block text-[10px] uppercase text-[#b45309] dark:text-[#ffc367]">
              Separate New Year Bonus (≤ €0.50 Neural Deep)
            </span>
            <strong className="mt-0.5 block text-base text-[#b45309] dark:text-[#ffc367]">
              {euro(walletBonus.availableBonusCents)}
              {walletBonus.heldBonusCents > 0 ? ` (${euro(walletBonus.heldBonusCents)} held)` : ""}
            </strong>
          </div>
          <div>
            <span className="block text-[10px] uppercase text-muted-foreground">Bonus Status &amp; 30-Day Window</span>
            <span className="mt-0.5 block text-foreground">
              {walletBonus.status === "active" && walletBonus.expiresAt
                ? `Active · expires ${walletBonus.expiresAt.slice(0, 10)}`
                : walletBonus.status === "pending_checkout"
                  ? "Pending checkout — complete payment (slot counted on payment)"
                  : walletBonus.status === "oversold"
                    ? "Offer sold out before payment settled (€10 paid credited, no bonus)"
                    : walletBonus.status === "revoked"
                      ? "Revoked (refund/dispute)"
                      : walletBonus.status === "expired"
                        ? "30-day window expired"
                        : walletBonus.status === "exhausted"
                          ? "Fully redeemed (€40.00)"
                          : "Not claimed yet"}
            </span>
          </div>
        </div>
      )}

      {/* CTA Row */}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {!signedIn ? (
          <Button
            onClick={onSignIn}
            className="min-h-11 bg-[#ffc367] px-5 font-mono text-xs font-bold uppercase tracking-wider text-[#140d02] hover:bg-[#ffd285] cursor-pointer"
          >
            <Coins className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Sign in to claim €50 for €10{remaining !== null ? ` · ${remaining} of ${maxSlots} left` : ""}
          </Button>
        ) : alreadyClaimed ? (
          <div className="inline-flex min-h-11 items-center gap-2 border border-[#00f5a0]/50 bg-[#00f5a0]/10 px-4 py-2 font-mono text-xs text-foreground">
            <CheckCircle2 className="h-4 w-4 text-[#00f5a0]" aria-hidden="true" />
            <span>
              {walletBonus?.status === "active"
                ? `Active on this wallet · ${euro(walletBonus.availableBonusCents)} bonus left`
                : `Offer status on this wallet: ${walletBonus?.status ?? "claimed"}`}
            </span>
          </div>
        ) : status && status.status !== "open" ? (
          <Button disabled className="min-h-11 font-mono text-xs uppercase">
            {status.status === "sold_out"
              ? "Sold Out (100 / 100 Claimed)"
              : status.status === "closed"
                ? "Offer Closed (Jan 7, 2027)"
                : "Checkout Temporarily Unavailable"}
          </Button>
        ) : (
          <Button
            disabled={claim.isPending || !canStartOrResume}
            onClick={() => {
              setCheckoutFallback(null);
              stripeTab.current = openCheckoutTab();
              claim.mutate();
            }}
            className="min-h-11 bg-[#ffc367] px-5 font-mono text-xs font-bold uppercase tracking-wider text-[#140d02] hover:bg-[#ffd285] cursor-pointer"
          >
            {claim.isPending ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />
            )}
            {hasPendingCheckout
              ? "Continue Pending €10 Checkout (€10 → €50)"
              : `Claim €50 for €10${remaining !== null ? ` · ${remaining} of ${maxSlots} left` : ""}`}
          </Button>
        )}

        <Button asChild variant="outline" className="min-h-11 font-mono text-xs uppercase">
          <a href={href("/market")}>
            Browse Eligible Storefront <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
          </a>
        </Button>

        <a
          href="/api/mpp/offers/new-year"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-mono text-xs text-primary underline hover:opacity-85"
        >
          Public Status JSON <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>

      {signedIn && walletBonus && !walletBonus.claimEligible && !alreadyClaimed && walletBonus.claimIneligibleReason && (
        <p className="mt-2 font-mono text-xs text-muted-foreground">{walletBonus.claimIneligibleReason}</p>
      )}

      {checkoutFallback && (
        <p className="mt-3 text-sm">
          <a className="font-mono text-primary underline" href={checkoutFallback} target="_blank" rel="noopener noreferrer">
            Popup blocked — continue to dedicated €10.00 New Year Stripe Checkout →
          </a>
        </p>
      )}

      {/* Eligible Low-Cost Neural Deep Services + Terms */}
      <div className="mt-5 grid gap-4 border-t border-border/70 pt-4 lg:grid-cols-2">
        <div>
          <h3 className="flex items-center gap-1.5 font-mono text-xs font-bold uppercase tracking-wider text-foreground">
            <ShieldCheck className="h-3.5 w-3.5 text-[#00f5a0]" aria-hidden="true" />
            Eligible Low-Cost Neural Deep Services (≤ €0.50)
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {status?.eligible.ruleSummary ??
              "First-party Neural Deep Network Ltd agents, utility MCP servers, and storefront artifacts/gigs priced at €0.01–€0.50 (1c–50c) per purchase."}
          </p>
          {status && status.eligible.offers.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {status.eligible.offers.slice(0, 8).map((o) => (
                <a
                  key={o.slug}
                  href={href(`/market#${o.slug}`)}
                  className="inline-flex items-center gap-1 border border-primary/30 bg-background/80 px-2 py-0.5 font-mono text-[11px] text-foreground hover:border-primary hover:text-primary"
                >
                  <span>{o.title.slice(0, 34)}{o.title.length > 34 ? "…" : ""}</span>
                  <span className="text-[#00f5a0]">· {euro(o.priceCents)}</span>
                </a>
              ))}
              {status.eligible.offers.length > 8 && (
                <a href={href("/market")} className="px-1.5 py-0.5 font-mono text-[11px] text-primary underline">
                  +{status.eligible.offers.length - 8} more in Storefront →
                </a>
              )}
            </div>
          )}
          {status && status.eligible.residents.length > 0 && (
            <p className="mt-2 font-mono text-[11px] text-muted-foreground">
              1c–5c MCP &amp; wallet micro-calls across {status.eligible.residents.length} first-party Neural Deep residents (
              {status.eligible.residents
                .slice(0, 6)
                .map((r) => r.name.split("—")[0]!.trim())
                .join(", ")}
              {status.eligible.residents.length > 6 ? ", …" : ""}).
            </p>
          )}
        </div>

        <div>
          <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-foreground">Offer Terms &amp; Guardrails</h3>
          <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-muted-foreground">
            <li>• <strong>1 per verified customer &amp; wallet</strong> · capped at the first <strong>100</strong> settled payments (slots are counted only when payment succeeds; starting checkout does not reserve a slot).</li>
            <li>• Closes <strong>Jan 7, 2027 23:59 Europe/Malta</strong>; €40 bonus expires <strong>30 days</strong> after activation.</li>
            <li>• <strong>Separate bonus ledger</strong>: non-transferable, no cash value, zero creator payouts or 70/20/10 royalties.</li>
            <li>• Excludes third-party/community residents, offers &gt; €0.50, A2A transfers, and bounty funding.</li>
            <li>• Failed gig/call executions automatically restore bonus; refund or dispute revokes remaining bonus.</li>
          </ul>
        </div>
      </div>

      {showBonusLedger && signedIn && walletBonus && walletBonus.entries.length > 0 && (
        <details className="mt-4 border-t border-border/70 pt-3 text-xs">
          <summary className="cursor-pointer font-mono text-muted-foreground">
            Separate promotional bonus ledger ({walletBonus.entries.length})
          </summary>
          <ul className="mt-2 divide-y">
            {walletBonus.entries.slice(0, 10).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="font-mono text-[#b45309] dark:text-[#ffc367]">
                  {e.deltaCents >= 0 ? `+${euro(e.deltaCents)}` : euro(e.deltaCents)}
                </span>
                <span className="text-muted-foreground">{e.note ?? e.kind}</span>
                <span className="ml-auto text-muted-foreground">{ago(e.at)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
