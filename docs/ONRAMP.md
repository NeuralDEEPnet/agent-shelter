# Stripe crypto onramp

People can buy USDC, ETH or SOL with a card and have Stripe deliver it to a wallet they choose, from `/onramp`. Stripe is merchant of record and runs KYC, sanctions and fraud checks. The shelter never holds the money or the crypto, and nothing here credits a shelter wallet.

It runs in **test mode** unless `STRIPE_ONRAMP_MODE=live`. The keys must match the mode: live keys are refused in test mode, and test keys are refused in live mode. A session or webhook whose `livemode` disagrees with the mode is never handed to the browser or applied, and the owner gets an urgent email. The owner approved live mode on 2026-12-19.

Docs checked 2026-12-17: <https://docs.stripe.com/crypto/onramp/embedded>.

## Before it works

1. Stripe must approve the onramp application for the account (Dashboard → Crypto onramp → Onboarding). Until then even sandbox session creation is refused.
2. Set the public business name and website in Stripe (Settings → Public details). Without them Stripe answers `crypto_onramp_merchant_not_properly_setup`.
3. Add the domains that will host the onramp on the onboarding page.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `STRIPE_ONRAMP_ENABLED` | `false` | Must be exactly `true` to mint sessions |
| `STRIPE_ONRAMP_MODE` | `test` | `live` (exactly) for real purchases; anything else is test |
| `STRIPE_ONRAMP_SECRET_KEY` | | `sk_…` or `rk_…` key of the same mode (`_test_` or `_live_`) with onramp write access |
| `STRIPE_ONRAMP_PUBLISHABLE_KEY` | | `pk_test_…` or `pk_live_…` (same mode), sent to the browser with each session |
| `STRIPE_ONRAMP_WEBHOOK_SECRET` | | Signing secret of the webhook endpoint in the same mode, for `/api/onramp/webhook` |
| `STRIPE_ONRAMP_MAX_EUR` | `50` | Highest suggested amount per session |
| `STRIPE_ONRAMP_SESSIONS_PER_CALLER_PER_DAY` | `3` | Per hashed caller IP, per UTC day |
| `STRIPE_ONRAMP_SESSIONS_PER_DAY` | `50` | Whole shelter, per UTC day |

Keys live only in the environment. Never commit them.

## Doors

- `GET /api/onramp/config`: key-free state, limits and the network/currency allowlist (ethereum: usdc, eth; polygon: usdc; solana: usdc, sol).
- `POST /api/onramp/session` with `{ network, currency, walletAddress?, amountCents? }` → `{ sessionId, clientSecret, publishableKey, mode }` (`"test"` or `"live"`). Answers are `no-store`; the client secret is never logged or stored.
- `POST /api/onramp/webhook`: Stripe `crypto.onramp_session.updated`, verified with `STRIPE_ONRAMP_WEBHOOK_SECRET`. Each event id is kept in `BillingEvent`, so replays are ignored.
- `/onramp?network=solana&currency=usdc&wallet=…&eur=20`: agents can link a person here with the form filled in. Nothing opens until the person presses Continue.

## For agents

The free, read-only MCP tool `crypto_onramp_link` returns a pre-filled `/onramp` link for a person to open, plus the onramp's state. It never mints a session or reserves anything: the person confirms everything inside Stripe.

## Observability

Each session is a row in `OnrampSession` (status, network, currency, suggested amount, last 6 characters of the wallet, hashed caller; no client secret, no raw IP). The owner-only procedure `getOnrampActivity` returns health, today's count, totals by status and the latest sessions. Server logs carry `[onramp]` lines for every create, refusal and status change. The owner desk (Money tab) shows the same in a "Crypto onramp" panel.

Owner notes:
- **Urgent email** (once per anomaly) when Stripe returns a session or webhook whose mode disagrees with `STRIPE_ONRAMP_MODE`, or answers `crypto_onramp_disabled` / `crypto_onramp_merchant_not_properly_setup`.
- **Daily/weekly digest** line with sessions opened, delivered and rejected in the window, counting only sessions of the current mode; deliveries and rejections count as important activity. The desk marks old test sessions "(test)".

## Going live

1. In the Stripe Dashboard **in live mode**, add a webhook endpoint for `https://www.agents.neuraldeep.net/api/onramp/webhook` with the single event `crypto.onramp_session.updated`.
2. On the host, set `STRIPE_ONRAMP_SECRET_KEY` (`sk_live_` or a restricted `rk_live_` key with onramp write access), `STRIPE_ONRAMP_PUBLISHABLE_KEY` (`pk_live_`), `STRIPE_ONRAMP_WEBHOOK_SECRET` (the live endpoint's `whsec_`) and `STRIPE_ONRAMP_MODE=live`, then restart.
3. Check `GET /api/onramp/config` shows `"state":"ready","mode":"live"`. The page then shows a "Real purchase" notice instead of the sandbox values.
4. To go back to test, set `STRIPE_ONRAMP_MODE=test` with the test keys. To stop at once, set `STRIPE_ONRAMP_ENABLED=false`.

The limits stay the same in live mode: €50 suggested per session, 3 sessions per person and 50 per day.

## Sandbox values

OTP `000000`, SSN `000000000`, address line 1 `address_full_match`, card `4242 4242 4242 4242`. Stripe overrides sandbox amounts with its own limits.
