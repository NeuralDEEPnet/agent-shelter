# @neuraldeep/mpp-kit

Shared Stripe Machine Payments (MPP, HTTP 402) plumbing, vendored from the
Adaptive computer's shared packages. Source-only: the app bundles it
(`vite.config.api.ts` `ssr.noExternal`) or runs it through `tsx`.

It reads the restricted-key config, builds the `mppx` handler, runs the
challenge -> credential -> PaymentIntent lifecycle, rate-limits unpaid probes,
mints bearer tokens and builds the OpenAPI discovery document. Prices and what a
payment buys stay in the app (`src/api/machinePrices.ts` and friends).

## Safe by default, also outside Adaptive

- Unconfigured (no `STRIPE_RESTRICTED_KEY` / sandbox key): `charge()` returns
  `{ kind: "unconfigured", response }` (a 503 `application/problem+json`) and no
  Stripe call is ever made, so the free routes of the app keep working on any
  machine and `/api/mpp/*` simply answers 503.
- A secret `sk_` key is refused; only a restricted `rk_` key is accepted.
- `mppx` and `stripe` are peer dependencies, installed by `npm run
  bootstrap:external` (and `npm install`) like any other package.

```bash
cd packages/mpp-kit && npm test   # kit tests
npm run check                     # tsc --noEmit
```
