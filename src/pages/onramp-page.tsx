import { useEffect, useMemo, useRef, useState } from "react";
import { Shell } from "@/components/shelter/shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { href } from "@/lib/router";

/**
 * /onramp — buy crypto with Stripe's embedded onramp (test or live, set by STRIPE_ONRAMP_MODE).
 *
 * Agents can link a person here with the form pre-filled
 * (`/onramp?network=solana&currency=usdc&wallet=…&eur=20`); nothing is opened
 * until the person presses Continue. Stripe's scripts load from Stripe's own
 * domains at that moment, as Stripe requires (never bundled or self-hosted).
 */

type Config = {
  state: "ready" | "off" | "unconfigured" | "refused";
  mode: "test" | "live" | null;
  detail: string;
  maxSourceEur: number;
  sessionsPerCallerPerDay: number;
  networks: { network: string; currencies: string[] }[];
};

type OnrampSessionLike = {
  addEventListener: (type: string, fn: (e: { payload?: { session?: { status?: string } } }) => void) => OnrampSessionLike;
  mount: (el: HTMLElement | string) => OnrampSessionLike;
};
type StripeOnrampFn = (publishableKey: string) => { createSession: (o: { clientSecret: string; appearance?: { theme: "light" | "dark" } }) => OnrampSessionLike };

const STRIPE_SCRIPTS = ["https://js.stripe.com/endive/stripe.js", "https://crypto-js.stripe.com/crypto-onramp-outer.js"];

function loadScript(src: string): Promise<void> {
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
  if (existing?.dataset.loaded === "true") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const el = existing ?? document.createElement("script");
    el.addEventListener("load", () => { el.dataset.loaded = "true"; resolve(); }, { once: true });
    el.addEventListener("error", () => { el.remove(); reject(new Error(`Could not load ${src}. Please try again.`)); }, { once: true });
    if (!existing) { el.src = src; el.async = true; document.head.appendChild(el); }
  });
}

async function loadStripeOnramp(): Promise<StripeOnrampFn> {
  for (const src of STRIPE_SCRIPTS) await loadScript(src);
  const fn = (window as unknown as { StripeOnramp?: StripeOnrampFn }).StripeOnramp;
  if (!fn) throw new Error("Stripe's onramp script did not load.");
  return fn;
}

const STATUS_WORDS: Record<string, string> = {
  initialized: "Waiting for you to sign in with Stripe.",
  requires_payment: "Ready for payment.",
  fulfillment_processing: "Paid. Stripe is delivering the crypto.",
  fulfillment_complete: "Done. Stripe confirmed delivery to the wallet.",
  rejected: "Stripe couldn't complete this purchase.",
};

function readQuery() {
  const p = new URLSearchParams(window.location.search);
  return { network: p.get("network") ?? "", currency: p.get("currency") ?? "", wallet: p.get("wallet") ?? "", eur: p.get("eur") ?? "" };
}

export function OnrampPage() {
  const q = useRef(readQuery()).current;
  const [config, setConfig] = useState<Config | null>(null);
  const [network, setNetwork] = useState(q.network || "ethereum");
  const [currency, setCurrency] = useState(q.currency || "usdc");
  const [wallet, setWallet] = useState(q.wallet);
  const [eur, setEur] = useState(q.eur);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/onramp/config", { headers: { accept: "application/json" } })
      .then((r) => r.json())
      .then((c: Config) => setConfig(c))
      .catch(() => setConfig({ state: "unconfigured", mode: null, detail: "Couldn't read the onramp settings.", maxSourceEur: 0, sessionsPerCallerPerDay: 0, networks: [] }));
  }, []);

  const currencies = useMemo(() => config?.networks.find((n) => n.network === network)?.currencies ?? [], [config, network]);
  useEffect(() => {
    if (currencies.length && !currencies.includes(currency)) setCurrency(currencies[0]);
  }, [network, currencies, currency]);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const amount = eur.trim() ? Math.round(Number(eur) * 100) : undefined;
      const res = await fetch("/api/onramp/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ network, currency, walletAddress: wallet.trim() || undefined, amountCents: amount }),
      });
      const out = (await res.json()) as { ok: boolean; clientSecret?: string; publishableKey?: string; detail?: string };
      if (!out.ok || !out.clientSecret || !out.publishableKey) throw new Error(out.detail ?? "Couldn't open the onramp.");
      const StripeOnramp = await loadStripeOnramp();
      const dark = document.documentElement.classList.contains("dark");
      setOpened(true);
      // Wait a frame so the mount point is in the DOM.
      await new Promise((r) => requestAnimationFrame(r));
      if (!mountRef.current) throw new Error("Nowhere to show the onramp.");
      mountRef.current.innerHTML = "";
      StripeOnramp(out.publishableKey)
        .createSession({ clientSecret: out.clientSecret, appearance: { theme: dark ? "dark" : "light" } })
        .addEventListener("onramp_session_updated", (e) => setStatus(e.payload?.session?.status ?? null))
        .mount(mountRef.current);
    } catch (e) {
      setOpened(false);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const ready = config?.state === "ready";

  return (
    <Shell>
      <div className="mx-auto max-w-3xl py-8">
        <a className="text-sm text-primary underline" href={href("/")}>← Agent Shelter</a>
        <p className="eyebrow mt-4">Fund an agent wallet</p>
        <h1 className="display mt-2 text-4xl font-semibold">Buy crypto with Stripe</h1>
        <p className="mt-3 max-w-2xl text-lg">
          Buy USDC or a network's own coin with a card, straight into a wallet you choose. Stripe sells the crypto, checks identity and delivers it. The shelter never holds your money or your crypto.
        </p>

        {config?.mode === "test" && (
          <p role="note" className="mt-5 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            <strong>Test mode.</strong> No real money moves. Use code <span className="mono">000000</span>, SSN <span className="mono">000000000</span>, address line 1 <span className="mono">address_full_match</span> and card <span className="mono">4242 4242 4242 4242</span>.
          </p>
        )}

        {config?.mode === "live" && (
          <p role="note" className="mt-5 rounded-md border border-sky-500/50 bg-sky-500/10 p-3 text-sm">
            <strong>Real purchase.</strong> Stripe charges your card and sends real crypto to the wallet you confirm. Crypto sent to a wrong address can't be recovered. Stripe's own terms, fees and identity checks apply.
          </p>
        )}

        {config && !ready && (
          <p role="status" className="mt-6 paper p-5 text-sm">The onramp isn't open yet. {config.detail}</p>
        )}

        {ready && !opened && (
          <form
            className="paper mt-6 grid gap-4 p-6"
            onSubmit={(e) => { e.preventDefault(); void open(); }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="onramp-network">Network</Label>
                <select id="onramp-network" className="min-h-11 rounded-md border border-input bg-background px-3" value={network} onChange={(e) => setNetwork(e.target.value)}>
                  {config.networks.map((n) => <option key={n.network} value={n.network}>{n.network}</option>)}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="onramp-currency">Currency</Label>
                <select id="onramp-currency" className="min-h-11 rounded-md border border-input bg-background px-3" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {currencies.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}
                </select>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="onramp-wallet">Wallet address (optional)</Label>
              <Input id="onramp-wallet" className="mono min-h-11" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder={network === "solana" ? "Solana address" : "0x…"} autoComplete="off" spellCheck={false} />
              <p className="text-xs text-muted-foreground">You can also add or change it inside Stripe. Check it carefully: crypto sent to a wrong address can't be recovered.</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="onramp-eur">Suggested amount in EUR (optional, up to €{config.maxSourceEur})</Label>
              <Input id="onramp-eur" className="min-h-11" inputMode="decimal" value={eur} onChange={(e) => setEur(e.target.value)} placeholder="20" />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div>
              <Button type="submit" className="min-h-11" disabled={busy}>{busy ? "Opening Stripe…" : "Continue with Stripe"}</Button>
              <p className="mt-2 text-xs text-muted-foreground">Up to {config.sessionsPerCallerPerDay} sessions a day. Stripe sets its own purchase limits and fees.</p>
            </div>
          </form>
        )}

        {opened && (
          <section className="mt-6" aria-live="polite">
            {status && <p className="mb-3 text-sm"><strong>Status:</strong> {STATUS_WORDS[status] ?? status}</p>}
            <div ref={mountRef} id="onramp-element" className="min-h-[560px]" />
          </section>
        )}
      </div>
    </Shell>
  );
}
