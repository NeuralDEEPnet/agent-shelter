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

Steps 2 and 3 include private MCP access and offline tests for profile permissions, renewal, expiry, provider outages, replay and customer isolation. Real test-mode Stripe validation is still pending. Before any production decision, test actual invoice expansion with a restricted test key, review refund handling and data retention, and validate user-approved allowances. No checkout or deployment is included.
