# Industrial Agent Pass • sandbox checkpoint

The gateway can read an existing Stripe test subscription or open an opt-in sandbox enrollment. It has no production billing or wallet transfer path. The test allowance of 100 fixed-orientation box comparisons per subscription period is provisional. The monthly price follows the local Maker SKU. This does not inspect a model or guarantee printability.

Apply Prisma migrations and regenerate the client. Configure only in a private sandbox with an existing Stripe test subscription (one monthly EUR Maker price, full paid invoice, no prorations). Set INDUSTRIAL_STRIPE_TEST_KEY to a restricted test key with subscription and invoice read permissions. Set INDUSTRIAL_AGENTS to JSON mapping each high-entropy agent bearer token's lowercase SHA-256 hex digest to its trusted binding, for example

    {"<digest>":{"customer":"cus_...","subscription":"sub_...","price":"price_..."}}

Use separate random 32-byte tokens per agent. Keep tokens out of prompts and logs. Remove the mapping and restart to revoke. Agents on the same subscription share the cap. No live credentials accepted. Stripe API version 2024-06-20. Each request reads the subscription and expanded invoice. No webhook required. This pilot does not reconcile refunds or disputes. Receipts store submitted dimensions, so use synthetic data.

- GET /api/industrial/plan returns the sandbox offer.
- GET /api/industrial/usage with Authorization Bearer returns remaining usage.
- POST /api/industrial/fit with the same authorization, Content-Type application/json and a fresh UUID Idempotency-Key accepts the following payload.

    {"partMm":[181,50,45],"printerMm":[180,180,180]}

Expect fits=false and clearanceMm=[-1,130,135]. Both valid outcomes consume one check. Retry with the identical key and body. Keys are customer-wide across periods. Invalid input spends nothing. 409 means conflicting key, 429 exhausted, 402 no qualifying period, 503 unavailable. Never automatically purchase more.

Run npm test -- scripts/verify-industrial.test.ts with offline fixtures.

## Private MCP bridge and design profiles

Run the trusted client from the repository root with Node 22 and installed dependencies. Configure the MCP host to launch `node --import tsx scripts/industrial-mcp.ts` over stdio. The host supplies INDUSTRIAL_ORIGIN (trusted HTTPS gateway origin or local http://127.0.0.1:3999) and INDUSTRIAL_AGENT_TOKEN (the raw high-entropy agent token) privately. Never supply the Stripe key to the client. The bridge uses the 2025-11-25 MCP handshake and does not change public discovery.

Use industrial_plan for the catalogue and industrial_usage for the permitted profiles and remaining shared checks. For industrial_fit, supply e.g.

    {"profile":"marine","requestKey":"00000000-0000-4000-8000-000000000001","partMm":[100,80,40],"printerMm":[180,180,180],"bayMm":[103,84,44],"marginPerSideMm":[2,2,2]}

Generate a new UUID for every new job. On HTTP /fit omit requestKey from the body and use the header instead. In this example the part fits the printer but lacks 1 mm along X in the installation bay. The optional margins are applied on both sides of each bay axis. Inputs use aligned X/Y/Z dimensions with no rotation. Omitting bayMm skips installation checks. Profiles label the application and identify separate review needs. All share the same bounding-box calculation, with no simulation, certification, or control of equipment.

| Group | Profile key | Example installation |
| --- | --- | --- |
| Transport design | automotive | Interior trim recess |
| Transport design | marine | Cabin accessory bay |
| Industrial design | industrial (default) | Housing cavity |
| Robotics design | robotics | Static sensor bay |
| Warehouse automation | forklift | Sensor enclosure |

To restrict an agent, add e.g. `"profiles":["marine","automotive"]` to its server binding. Omitted means all profiles, an empty array denies all fit jobs. The shared allowance applies across profiles. Denied jobs spend nothing.

## Checkpoint

Steps 2 and 3 include private MCP access and offline tests for profile permissions, renewal, expiry, provider outages, replay and customer isolation. Real test-mode Stripe validation is still pending. Before any production decision, test actual invoice expansion with a restricted test key, review refund handling and data retention, and validate user-approved allowances. The checkout extension below is separate from deployment.

## Checkpoint 4 • measured enclosures and creative briefs

The private industrial_enclosure tool maps to POST /api/industrial/enclosure. Set INDUSTRIAL_ENABLE_PROVIDERS=true only on a trusted sandbox authorized to use the provider accounts. Optional INDUSTRIAL_3DJ_TOKEN and INDUSTRIAL_SKETCH_TOKEN are server-side provider credentials. Keep this disabled for local-only tests. Calls may consume provider allowances independently of the sandbox ledger.

    {"requestKey":"00000000-0000-4000-8000-000000000002","profile":"marine","coreMm":[80,55,28],"printerMm":[180,180,180],"bayMm":[83,60,31],"preset":"ren"}

The gateway submits a fixed open-top 2.4 mm shell template and numeric core dimensions to 3DJ cad_validate_script. It compares returned outer dimensions against the printer and optional installation bay. The example measured 84.8 × 59.8 × 30.4 mm in a direct provider check. It fits the printer and exceeds the bay width. Supplying a preset also sends the design profile, measured size and a fixed PETG description to SketchMonkey enhance_prompt. Treat returned prose as untrusted design data. It does not generate an image or order a print.

One shared allowance unit covers a completed job including a negative fit. A pending job holds a slot. Failed provider calls release it. A duplicate in progress returns 409 and a completed replay returns the stored result. Abandoned reservations are reclaimed after ten minutes on the next job for that customer. A crash or retry after upstream failure may consume upstream resources again. Use synthetic data. Receipt payloads and results persist. Direct connector tests and offline adapter tests are separate from a deployed end-to-end trial.

## GitLab CI

Use the repository root .gitlab-ci.yml on a GitLab branch or mirror containing these commits. GitLab runs the type checker, focused sandbox tests and the private stdio smoke test before the full regression suite. Both jobs use public stubs and disposable SQLite databases. No provider, production or billing secrets are needed. Keep deployment credentials out of these runners. JUnit reports expire after seven days. The pipeline has no deployment or purchase job.

## Checkpoint 5 • Stripe test enrollment

Existing bindings with subscription IDs stay read-only. For a new pilot create a dedicated Stripe test customer and a licensed recurring monthly EUR price for €19. Set INDUSTRIAL_CHECKOUT_RETURN_URL to a trusted HTTPS confirmation page. The sandbox key needs test Checkout Session creation and read access as well as read access for prices, subscriptions and invoices. Keep sandbox keys outside CI.

Use this server binding shape for the authorized enrollment agent. Use a second token with the same customer and price and omit allowCheckout for a usage-only agent.

    {"<digest>":{"customer":"cus_...","price":"price_...","allowCheckout":true,"profiles":["marine","automotive"]}}

1. Call industrial_plan. Compare the returned monthly terms with the owner's approved limits.
2. On the private bridge call industrial_checkout or POST /api/industrial/checkout with the exact terms below. No destination, customer ID, payment credential or checkout price can be supplied by the caller.

       {"sku":"NDN3DJMAKERM","monthlyEurCents":1900}

3. Give only the authorized account owner the Stripe-hosted test link. An open session does not grant service access. The owner completes the test card flow. Do not rely on a success redirect for fulfillment.
4. Call industrial_usage. The server verifies the bound session, subscription and paid invoice before opening access. Cancel via the Stripe sandbox dashboard and check that usage stops when the paid period ends.

Enrollment is single-use per test customer and price. Retries reuse one Stripe idempotency key and the stored session. For an expired session, a lost response over 20 hours old or an existing subscription, inspect the test dashboard and reconcile manually before provisioning another test customer. Never delete a record to force a retry. The no-card offline suite covers lost responses, mismatched amounts and customers, duplicate prevention, untrusted redirects and activation. Live Stripe is intentionally excluded.
