# Custom Domain Status — `agent-shelter` (`4pKTfXcjBFfY3LAz`)

- **Checked at:** `2026-12-19T03:45Z` (`2026-12-19 04:45 Europe/Malta`)
- **App:** `agent-shelter` (`appId: 4pKTfXcjBFfY3LAz`, default subdomain: `agent-shelter-neuraldeepnet.adaptive.ai`)
- **Platform capability note:** Adaptive App Settings → **Publishing → Custom Domain** exposes a **single** custom domain slot per app. It does not support attaching multiple custom domains to the same app simultaneously, nor does it provide a built-in primary/alias or `www` → bare redirect setting.

## Custom Domains on This App

| Domain | Attached in Adaptive | Adaptive Status | Live HTTPS Check (`2026-12-19T03:45Z`) | Notes |
| --- | --- | --- | --- | --- |
| `agents.neuraldeep.net` | Yes (sole custom domain slot) | **active** (`Status: live`) | **HTTP/2 200 OK** (TLS 1.3 valid; `CN=agents.neuraldeep.net`, issuer `Cloudflare TLS Issuing ECC CA 8`, valid `2026-12-19T03:34:58Z` – `2027-03-19T03:43:43Z`) | Already configured on the app; Cloudflare edge cutover completed during verification. Serving `/`, `/about.md`, and `/llms.txt` (`x-custom-domain: agents.neuraldeep.net`, `x-boxman-app-id: 4pKTfXcjBFfY3LAz`). |
| `www.agents.neuraldeep.net` | No (not attachable alongside bare domain on Adaptive) | **inactive / detached** | **TLS handshake failure** (`sslv3 alert handshake failure`); HTTP returns `409 Conflict` (`error code: 1001`) | Because Adaptive only allows one custom domain per app, switching the single slot to `agents.neuraldeep.net` deprovisioned the `www.agents.neuraldeep.net` Cloudflare custom hostname. |

## Required DNS Records for `agents.neuraldeep.net`

The following records are requested verbatim by Adaptive App Settings → Publishing → Custom Domain:

| Step | Type | Name (relative to `neuraldeep.net`) | FQDN | Value | Current Live DNS State |
| --- | --- | --- | --- | --- | --- |
| Step 1 (Routing) | `CNAME` | `agents` | `agents.neuraldeep.net` | `agent-shelter-neuraldeepnet.acdomain.services` | **Present & matching** |
| Step 2 (TLS DCV Verification) | `CNAME` | `_acme-challenge.agents` | `_acme-challenge.agents.neuraldeep.net` | `agents.neuraldeep.net.ccc402cae2fcbd25.dcv.cloudflare.com` | **Present & matching** |

> **Cloudflare DNS note:** If DNS for `neuraldeep.net` is managed through Cloudflare, keep Cloudflare proxy disabled (DNS only) on `_acme-challenge.agents` so DCV certificate renewal succeeds.

## Follow-ups (Not Changed Here)

1. **Keeping `www.agents.neuraldeep.net` working:** Since Adaptive cannot attach a second custom domain to `agent-shelter`, configure a DNS/edge redirect at the `neuraldeep.net` DNS provider (e.g., Cloudflare Redirect Rule or registrar URL redirect) from `https://www.agents.neuraldeep.net/*` → `https://agents.neuraldeep.net/$1` (301/308), replacing the stale `www.agents.neuraldeep.net` → `agent-shelter-neuraldeepnet.acdomain.services` CNAME (and removing the unused `_acme-challenge.www.agents` CNAME once redirected).
2. **App env vars / canonical metadata:** Per task constraints, Stripe settings, `.env*` files (`VITE_BASE_URL` / `VITE_ROOT_URL`), app code, and deployments were **not** modified.
