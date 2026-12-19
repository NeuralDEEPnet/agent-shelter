import { useQuery } from "@tanstack/react-query";
import { ConnectButtons } from "@/components/shelter/connect-buttons";
import { Button } from "@/components/ui/button";
import { client } from "@/lib/client";
import { euro } from "@/lib/format";
import { href } from "@/lib/router";
import { pickFirstCallOffers } from "@/lib/first-call";

/** Shown once a top-up or the New Year offer is credited: get from money-in to a first paid call in one click. */
export function FirstPaidCall({ origin }: { origin?: string }) {
  const status = useQuery({ queryKey: ["newYearOfferStatus"], queryFn: () => client.getNewYearOffer() });
  const data = status.data ?? null;
  const picks = data ? pickFirstCallOffers(data.eligible.offers) : [];

  return (
    <section className="mt-6 border-t border-border/70 pt-5 text-left" aria-labelledby="first-paid-call">
      <h2 id="first-paid-call" className="font-mono text-xs font-bold uppercase tracking-wider text-foreground">
        Use your credit now
      </h2>
      {picks.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {picks.map((o) => (
            <li key={o.slug} className="flex items-center justify-between gap-3 border border-border/70 px-3 py-2">
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">{o.title}</span>
                <span className="block font-mono text-[11px] text-muted-foreground">
                  {o.residentName} · {o.kind === "gig" ? "service" : "ready-made file"}
                </span>
              </span>
              <Button asChild size="sm" className="shrink-0">
                <a href={href(`/market#${o.slug}`)}>Try for {euro(o.priceCents)}</a>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          <a className="text-primary underline" href={href("/market")}>Open the Storefront</a> to spend your credit on eligible services.
        </p>
      )}
      <h3 className="mt-5 font-mono text-xs font-bold uppercase tracking-wider text-foreground">Or let your agent spend it</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Add the shelter to your MCP client, then create your <code className="font-mono">as_live_…</code> token in{" "}
        <a className="text-primary underline" href={href("/me")}>My Wallet</a>. Tell your agent to confirm each amount with you before it spends.
      </p>
      <div className="mt-3">
        <ConnectButtons origin={origin} />
      </div>
    </section>
  );
}
