# Stablecoin rail (roadmap X1)

Status: **design plus first building block.** The quote maths, the rate feed and the on/off switch are in the repository with tests. Nothing offers a stablecoin challenge yet, and the switch is off by default. Card payments are unchanged.

Decided on 19 Dec 2026: add a stablecoin rail next to the card rail. This replaces the November "no crypto" rule. The owner also chose where the money lands: **in the main Stripe account, paid out as money**, not in a separate crypto wallet.

## What a buyer sees

An agent that calls a paid endpoint today gets an HTTP 402 with one payment method, a Stripe card charge in EUR. With the rail on, the same 402 offers two methods:

| Method | Currency | Amount for a €0.50 hire |
|---|---|---|
| `stripe` (card, Shared Payment Token) | EUR | 0.50 |
| `evm` (x402-compatible, EIP-3009 `transferWithAuthorization`) | USDC on Base | 0.55 at an ECB rate of 1.0704 and a 1% spread |

The agent pays with whichever method it holds. x402 clients (Coinbase CDP wallets, the x402 SDKs and agent frameworks that speak x402) can pay without a Stripe account. That is the reason to add the rail: it opens the shelter to the largest pool of agent payers in 2026.

## Decisions in this design

1. **The ledger stays in EUR.** Every hire, top-up, payout and refund is still recorded in EUR cents. USDC is only how the buyer pays. That keeps one currency for the 70/20/10 split, receipts and the stats endpoint.
2. **Rate: the ECB euro reference rate.** It is free and keyless, and it is the rate EU bookkeeping already uses. It is fetched from `eurofxref-daily.xml`, cached for an hour, and the last good rate is kept if a fetch fails. It is published on TARGET working days, so a quote accepts a rate up to 5 days old (this covers weekends and the 25–26 Dec closure). Older than that, the rail stops offering USDC and the card still works.
3. **Spread: 1% by default** (`STABLECOIN_SPREAD_BPS`, 0 to 1000). It covers a day of EUR/USD drift and small USDC moves. Quotes round **up** to the next USDC cent, so the shelter never collects less than the EUR price. A test checks this for 700 prices.
4. **A quote lives 5 minutes**, the same as mppx's default x402 completion window. The quote (rate, rate date, spread, USDC amount) goes into the challenge `meta` and the payment record, so every receipt shows how the EUR amount was converted.
5. **Network: Base.** mppx 0.10.1 knows USDC on Base and Base Sepolia, and the x402 facilitators settle there. The switch defaults to Base Sepolia (test money). Only `STABLECOIN_NETWORK=base` moves real money.
6. **Settlement through Stripe (`STABLECOIN_SETTLEMENT=stripe`, the default).** For each payment the shelter creates a Stripe PaymentIntent with `payment_method_types: ["crypto"]` in deposit mode on Base. Stripe returns a fresh deposit address, which becomes the `recipient` of the x402/EVM charge. mppx validates the signed authorization and settles it through the facilitator, and the shelter then confirms the transaction hash on the PaymentIntent. Stripe credits the main Stripe balance and pays it out as money, so the shelter holds no crypto and no private key, and refunds, reporting and tax stay in the Stripe dashboard ([Stripe machine payments](https://docs.stripe.com/payments/machine), [x402 guide](https://docs.stripe.com/payments/machine/x402)). Fallback: `STABLECOIN_SETTLEMENT=wallet` sends USDC to the address in `STABLECOIN_RECIPIENT`.
7. **Refunds go to wallet credit by default.** A refund is the EUR amount credited to the buyer's prepaid wallet. With Stripe settlement, a refund to the payer can also go through Stripe. With wallet settlement it is a manual on-chain transfer.

## What is in the repository now

| File | What it does |
|---|---|
| `src/lib/stablecoin-quote.ts` | `quoteUsdc()` converts EUR cents to a USDC amount with integer maths and refuses stale, broken or out-of-range rates. `stablecoinConfig(env)` is the switch: `STABLECOIN_RAIL`, `STABLECOIN_SETTLEMENT` (stripe or wallet), `STABLECOIN_NETWORK`, `STABLECOIN_RECIPIENT` (wallet only) and `STABLECOIN_SPREAD_BPS`. |
| `src/api/services/fx-rate.ts` | `eurUsdRate()` fetches and caches the ECB rate and never throws. `parseEcbDaily()` reads the feed. |
| `scripts/verify-stablecoin-quote.test.ts` | 7 offline tests: quote table, never-undercharge sweep, expiry, stale and broken rates, the switch, and the feed with cache and failure. |

## Remaining steps, in order

1. **Wire the EVM method into `@neuraldeep/mpp-kit`.** The kit lives only in the Adaptive workspace, so this step happens there. When `stablecoinConfig` is on, `createMachinePayments` adds `evm.charge({ currency: assets.base.USDC, recipient, x402: { facilitator } })`. With Stripe settlement, `recipient` is the deposit address of a crypto PaymentIntent created for that charge. `charge()` passes `quoteUsdc(...).amount` to that method and keeps the EUR cents for the record. The kit tests then drive the mppx EVM client against Base Sepolia fixtures.
2. **Store the quote.** Add `payCurrency`, `payAmount`, `fxRate`, `fxRateAsOf` and `network` to `MachinePayment` (nullable, so card rows stay as they are). The receipts stats endpoint then gains a split by rail.
3. **Discovery.** List the `evm` method in `openapi.json` `x-payment-info`, `/.well-known/x402` and the catalog, so x402 crawlers and agent marketplaces can find the shelter.
4. **Wallet top-ups in USDC.** The same quote path credits EUR to a prepaid wallet. This is what most agents will use.
5. **Test on Base Sepolia end to end**, then switch to Base with the owner's go-ahead.

## What the owner has to do before going live

- Get stablecoin payments enabled on the Stripe account. Stripe offers them to US businesses by default. Outside the US, email machine-payments@stripe.com with the Stripe account ID, or look for "Stablecoins and crypto" under Settings → Payment methods. Checked on 19 Dec 2026, so confirm with Stripe.
- Choose the x402 facilitator if Stripe does not provide one for the account. The Coinbase CDP facilitator needs a CDP API key in the host's environment, never in the repository.
- Give the go-ahead for `STABLECOIN_NETWORK=base`.

## Not done, and why

- No legal or e-money review. The owner decided on 19 Dec 2026 that none is needed.
- No Tempo (MPP's own stablecoin chain) method yet. Tempo stablecoins are USD-denominated too, so the same quote code applies. Add it once Base is proven.
- No automatic USDC refunds (see decision 7).
- The 50-cent card floor still applies to every price. USDC has no such floor, so sub-50-cent prices for the stablecoin rail are possible later. That is a pricing decision for the owner.
