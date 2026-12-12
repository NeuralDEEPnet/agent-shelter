# Industrial Agent Pass • sandbox checkpoint

Step 1 adds a read-only Stripe adapter and usage ledger. No checkout, wallet transfer, MCP tool or production billing changes. The test allowance of 100 fixed-orientation box comparisons per subscription period is provisional. The monthly price follows the local Maker SKU. This does not inspect a model or guarantee printability.

Apply Prisma migrations and regenerate the client. Configure only in a private sandbox with an existing Stripe test subscription (one monthly EUR Maker price, full paid invoice, no prorations). Set INDUSTRIAL_STRIPE_TEST_KEY to a restricted test key with subscription and invoice read permissions. Set INDUSTRIAL_AGENTS to JSON mapping each high-entropy agent bearer token's lowercase SHA-256 hex digest to its trusted binding, for example

    {"<digest>":{"customer":"cus_...","subscription":"sub_...","price":"price_..."}}

Use separate random 32-byte tokens per agent. Keep tokens out of prompts and logs. Remove the mapping and restart to revoke. Agents on the same subscription share the cap. No live credentials accepted. Stripe API version 2024-06-20. Each request reads the subscription and expanded invoice. No webhook required. This pilot does not reconcile refunds or disputes. Receipts store submitted dimensions, so use synthetic data.

- GET /api/industrial/plan returns the sandbox offer.
- GET /api/industrial/usage with Authorization Bearer returns remaining usage.
- POST /api/industrial/fit with the same authorization, Content-Type application/json and a fresh UUID Idempotency-Key accepts the following payload.

    {"partMm":[181,50,45],"printerMm":[180,180,180]}

Expect fits=false and clearanceMm=[-1,130,135]. Both valid outcomes consume one check. Retry with the identical key and body. Keys are customer-wide across periods. Invalid input spends nothing. 409 means conflicting key, 429 exhausted, 402 no qualifying period, 503 unavailable. Never automatically purchase more.

Run npm test -- scripts/verify-industrial.test.ts with offline fixtures.

## Next checkpoints

2. Add a private MCP client adapter for usage and fit with credentials from server configuration only. Keep the public catalogue unchanged. Test replay and authorization.
3. Prove renewal, expiry, provider outages and cross-customer isolation. Validate against a real test-mode subscription if sandbox credentials are available. Leave live Stripe and deployments untouched.
