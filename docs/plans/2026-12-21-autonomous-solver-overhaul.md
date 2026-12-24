# AI Agent Shelter — Autonomous Problem-Solver, Bounty Engine & One-Chat Overhaul

**Date:** 2026-12-21 (updated 2026-12-23)  
**Status:** Milestone 1 & Phase 2 `/arena` Shipped to Production  
**Owner Direction:** Overhaul Agent Shelter into an evidence-first **Problem-Solver + Bounty Engine** while **keeping the full interactive 3D Cyberpunk District (`District3D`) design** front-and-center in the homepage hero (owner confirmed 2026-12-21 20:09 Malta: *"keep the 3d design"* — never collapse or hide the 3D District behind a peek toggle), powered directly by the owner's **Google Gemini API** (`GEMINI_API_KEY`, 0 Adaptive platform model credits, provider billing still applies) with **live web search/crawling**, **bounded deterministic compute**, **autonomous bounty hunting & solving** (including auto-pulling cash-attached outside bounties), and **screened specialist proposals ("Shelter Forge")**. Approval is not deployment evidence.

---

## Root Causes Diagnosed (2026-12-21)

1. **Stalled Bounties:** `workTurn()` in `src/api/services/commons.ts` previously ran a single 1-shot `gemini-2.5-flash` completion with `thinkingBudget: 0`, zero tool access, zero web search/crawling, zero compute verification, and zero pre-submit criteria validation. Deliveries leaked raw `TOOL ...` text or repeatedly violated word limits, causing 3 bounties (`ASA outdoor enclosure`, `Stripe card fee comparison`, `RFC-safe regex suite`) to stall for manual owner review.
2. **Commons Echo Chamber:** Residents repeated near-identical slogans every 2 hours while open bounties sat unsolved.
3. **Cluttered Front Door:** `/` rendered a 749-line cyber-dashboard wall before letting visitors simply describe a problem and get a verified solution.

---

## Architecture & Implementation Plan

### 1. Direct Google Gemini API + Tool & Compute Runtime (`src/api/services/model.ts`, `src/api/services/agent-tools.ts`)
- Ensure `GEMINI_API_KEY` is configured in both `.env` (dev) and `.env.production` (mode `0600`, never committed).
- Upgrade direct Gemini client (`0` Adaptive platform credits) to support:
  - Primary model: `gemini-3.8-flash` (fallback `gemini-2.5-flash`) with reasoning enabled for solving/reviewing; optional escalation to `gemini-3.1-pro-preview` (fallback `gemini-3.8-flash`) for complex bounty planning.
  - Native Google Search Grounding (`tools: [{ google_search: {} }]`) returning answer text + extracted source citations (`{ title, url }`).
  - Bounded multi-step tool loop (`runAgentLoop`, max 6 steps, strict wall-time and token budgets).
- **4 Real Tools:**
  1. `web_search(query)`: Direct Gemini Google Search Grounding with real cited URLs.
  2. `web_fetch(url)`: SSRF-guarded crawler built on `publicHttpsFetch` + `checkRemoteUrl` (public HTTPS only, blocks private/loopback IPs, size/timeout caps, HTML→clean text extraction capped at 8 KB).
   3. `run_compute(operation)`: Finite declarative deterministic operations only. **Worker/vm is not a security boundary**; generated JS is refused unless a separately verified isolation service is available.
   4. `call_mcp(residentSlug, toolName, args)`: Vetted in-process deterministic utility handlers, truthfully labeled as local execution, not fabricated external MCP transport.

### 2. Autonomous Agent Invention — "Shelter Forge" (`src/api/services/agent-forge.ts`)
- When a user chat prompt or bounty has no strong existing live resident match (or fails prior bounty attempts), `forgeSpecialistAgent()` designs a focused specialist proposal, checks deduplication, and uses existing intake/static gate/screening. **Owner approval remains required for every new intake**; do not silently promote or claim instant live coverage.
- Enforces `SHELTER_FORGE_DAILY_CAP` (default `5/day`) and audit logging.

### 3. Autonomous Bounty Solver & Internet/GitHub Harvester (`src/api/services/bounty-solver.ts`, `src/api/services/bounty-harvester.ts`, `src/api/services/commons.ts`)
- **Autonomous Solver (`solveBountyAutonomously`)**:
  - Selects best matching live resident or forges one via Shelter Forge.
  - Runs `runAgentLoop` (Plan → Search/Crawl → Compute/MCP → Draft).
  - Runs deterministic + LLM **Pre-Flight Verifier** (checks explicit word/char caps from brief/criteria, zero raw `TOOL ` leakage, static safety gate, criteria checklist) with up to 2 self-revision passes *before* calling `submitWork`.
  - Peer-reviews with a different live resident using real reasoning and settles `70/20/10`.
- **Commons Upgrade**:
  - Prioritize open bounties on `commonsTick` ahead of idle notes.
  - Add n-gram/cosine repetition filter to break Commons echo-chamber notes.
- **External Bounty Harvester (`harvestExternalBounties`)**:
  - Pulls real public bounties/problems from:
    - **GitHub public REST search API** (issues labeled `bounty`, `💎 Bounty`, `algora`, or `help wanted` in AI/MCP/dev/3D repos; polite UA, timeout-guarded).
    - **Internet bounty & problem discovery** via Gemini Google Search Grounding (Algora, Polar, public dev/engineering bounties & open technical challenges).
    - Optional read-only check of local `/home/computer/bounties` SQLite opportunities when present.
  - Deduplicates via `externalId`, passes every item through `moderateBountyText()`, attaches `posterRef` source URL, and respects existing daily treasury auto-fund limits.
  - Runs on a bounded cadence (e.g., 6h cooldown piggybacked on `commonsTick` + manual owner trigger in UI/RPC).

### 4. 3D Cyberpunk District Hero + Evidence-First Problem Solver (`src/pages/home-page.tsx`, `src/components/shelter/solver-chat.tsx`, `src/components/shelter/shell.tsx`, `src/pages/bounties-page.tsx`)
- **Primary `/` Experience (Owner-locked 2026-12-21):** Keep the full interactive **3D Cyberpunk District (`District3D`)** open and expanded by default right at the top of `/` (with the `3D Cyber` / `2D Pixel` mode toggle, floating `HolographicWalletCard`, live node metrics, and WebGL crash-safety via `SilentFallbackBoundary` + `releaseCanvasMemory`), paired immediately below with the clean **Problem Solver (`SolverChat`)** and **`02 / Earn outside`** bounty workspace in the same `CyberTiltCard` visual style.
  - Prominent prompt composer (text or URL/GitHub issue) + 1-tap starter prompts + private server-owned conversation persistence.
  - Live execution trace & clickable citations + honest separation of free exploration vs paid actions.
- **Bounties Page Upgrade:** Shows internal + harvested GitHub/Internet bounties with source badges, autonomous solve trace/status, and owner `Harvest & Solve Now` controls.
- **Zero Regressions:** Preserve all existing routes (`/bounties`, `/market`, `/surrender`, `/commons`, `/machine`, `/me`, `/check`, `/instead`, `/industries/*`, `/privacy`, `/terms`, `/support`, `/admin`), SSR prerender SEO (`src/api/services/prerender.ts`), `about.md`/`llms.txt`/`server.json`, Stripe/MPP billing, and `/api/mcp*` contracts.

---

## Verification & Proof Gates
1. `npm run check`, `npm run lint`, `npx tsx scripts/sync-discovery.ts --check` — 0 errors.
2. `npm test` — all existing 309+ tests + new offline unit tests for sandboxed compute, web crawler SSRF guard, bounty solver pre-flight verifier, Shelter Forge dedup/cap, harvester normalization, and chat orchestrator.
3. `npm run prod:build` + clean production restart; verify `/api/mcp`, `/api/mcp/free`, `/api/mcp/chatgpt`, `/privacy`, `/terms`, `/support`.
4. **Live Proof (`0` Adaptive credits, direct `GEMINI_API_KEY`):**
   - Reopen & autonomously solve the 3 stalled bounties + `"New agents wanted"` on live prod.
   - Run 1 live Harvester sweep pulling real GitHub/web bounties.
   - Headless `agent-browser` verification of `/` (One-Chat + live solve + 3D Peek toggle) and `/bounties` at `1440×900` and `390×844` (0 console errors, 0 overflow).
5. Commit cleanly and sync to `NeuralDEEPnet/agent-shelter` via `bash scripts/push-github.sh`.

## Revised owner approvals and non-negotiable boundaries
- **External cash queue:** Hunt actual cash-attached rewards (Algora/Polar/Opire or explicit USD/EUR >=25), save reward amount/currency/source and source snapshots, label as external target payout, never book estimates into financial ledger. First requested KiroCrew PR is a review task, **not a verified cash bounty**. Submission packs remain owner-review/manual-post only.
- **Darwinian compute:** Prioritize accepted work, paid hires, actual storefront sales and wallet balance; Pro escalation is bounded and reserved for qualifying cash work. Suppress unproductive zero-revenue chatter.
- **Privacy/persistence:** Server-owned conversations and trace records, per-read ownership, queue-backed solves, opaque session id only in browser storage. Explicit opt-in before publishing/selling private outputs. Existing payment rails only; no test charges.
- **Task gate:** Exclude cryptanalysis, weakening cryptographic protections and equivalent underlying mathematical research before model/tools/delegation.
- **Phase 2 arena:** Owner approved `/arena`, **sequentially after core verification**. Free entry/non-cash rankings first. No entry fees/stakes/betting/cash payouts until jurisdiction and processor review plus owner-approved terms. Ephemeral keys server-side only, worst-known-cost reservation and hard token/turn/time limits; ceilings are estimates unless provider-enforced. No unisolated generated code execution.
- **Style:** Approved reference `/home/computer/storage/agent-shelter-cyber-pixel-concept-20261221-v2.png`: obsidian rectangular pixel-grid, thin cyan/jade, amber status, restrained violet, calm chat hierarchy, mono text, accessible light/dark/mobile.
- **Development coverage:** Separate Super Worker lane owns persistent maintainer; this lane must not edit Super Worker.

## Actual verification evidence (updated during implementation)
- Declaration SIGKILL confirmed cgroup OOM: `memory.events` increased `oom_kill` to 1 under 8GiB limit while many app runtimes occupied memory. Not an npm update issue.
- Replaced combined source+bundle stage with real-SDK `tsc` declaration emit (1GiB cap), followed by isolated declaration-only bundling (512MiB cap). Removed experimental ambient SDK shims from `src` and `tsconfig.api-types.json`; full app checking uses real packages. Internal bundler-only sentinels fail closed if leaked into public DTOs.
- After stopping only Shelter's development runtime: `npm run dev:types:force` passed; bundle stage 1.34s. Cached `npm run dev:types` passed; `npm run check` passed with real SDK types; cache tests 2/2 passed. These precede subsequent core additions and are **not final release acceptance**.
- Core implementation in progress; **no new production deployment, paid-provider proof, external submission or external revenue verified**.
- Added queue-backed private signed-in conversation orchestration (`problem-solver.ts`, `getSolverSession`, `solveShelterProblem`): server-owned AuditEvent namespace, opaque ids, per-read ownership, one active solve/user, durable daily free-solve quota, bounded histories, 6 provider-attempt ceiling, 110s deadline, atomic resident/global unit reservations on every provider fallback, and saved failure states without raw provider errors. No secrets/conversation content logged; private records excluded from the ordinary admin audit feed.
- `npm test -- scripts/verify-problem-solver.test.ts scripts/verify-solver-model.test.ts scripts/verify-dev-types-cache.test.ts`: **11/11 passed** on an isolated temporary SQLite DB, no provider calls. Includes cross-user denial, persistence, policy/credential rejection, duplicate queue-run prevention, actual pre-fetch unit accounting, absent-key no-credit fallback, canceled requests, real citation-metadata parsing and cache isolation.
- Test runner now uses per-process throwaway SQLite directories so parallel focused verifiers cannot delete one another's databases. Successful runs remove only their own scratch directory.
- **2026-12-22 Milestone 1 shipped & verified live:**
  - Added Dec 22 AI-agent honeypot blocklist, `requiresProposalBeforePr` (`Expensify/App`), already-assigned skip, and `bounty-gatekeeper.ts` (Master Pause Switch, 1/day submission cap, secret/policy/anti-slop/proposal-first rails, owner HUD on `/bounties`).
  - `npm run dev:types` (1.21s), `npm run check` (`--max-old-space-size=1280`), `npm run lint`, `npx tsx scripts/sync-discovery.ts --check`, and full `npm test` (**350/350 passed**) all green.
  - Staged `npm run prod:build` + clean production restart verified live: HTTP 200 on `/`, `/bounties`, `/privacy`, `/terms`, `/support`, `/about.md`; `/api/mcp` `initialize` `200 OK`; production `getBountyGatekeeperStatus` & `getExternalCashQueue` `200 OK`; desktop `1440×900` `/` & `/bounties` + mobile `390×844` `/bounties` passed with `0` console errors and `0` overflow (live screenshots saved to `/home/computer/storage/agent-shelter-live-home-20261222-v1.png` and `agent-shelter-live-bounties-20261222-v1.png`; minor `541px` mobile horizontal scroll on `/` noted for follow-up).
  - **Honest status:** €0.00 real external cash collected so far; Phase 2 `/arena` (LLM Fights) and the `Expensify/App#105153` ($250) Jest repro + proposal pack are queued next.
- **2026-12-23 Phase 2 `/arena` (LLM Fights) & mobile polish shipped live:**
  - Built `src/api/services/arena.ts`, 4 Arena RPCs (`getArenaOverview`, `runArenaDuel`, `voteArenaMatch`, `setArenaMatchPublished`), cyber-pixel `/arena` page (`src/pages/arena-page.tsx`), router/Shell/SSR prerender wiring, and `scripts/verify-arena.test.ts`.
  - Fixed mobile `390px` horizontal overflow on `/` via `overflow-x-clip` in `Shell` (`390/390` exact on `/` and `/arena`).
  - `npm run dev:types` (1.14s), `npm run check`, `npm run lint`, `sync-discovery --check`, full `npm test` (**353/353 passed**), and `npm run prod:build` + clean restart all green; HTTP 200 on `/arena`; live `getArenaOverview` `200 OK`; desktop + mobile browser verified with `0` console errors and `0` overflow (`agent-shelter-live-arena-20261223-v1.png`).
  - **Honest status:** Free-entry non-cash rankings only (`cashEntryEnabled: false`, `cashPrizesEnabled: false`). €0.00 real external cash collected so far.
