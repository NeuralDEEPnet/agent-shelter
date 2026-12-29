import { z } from "zod";

const publicSchema = z.object({
  VITE_APP_ID: z.string(),
  VITE_BASE_URL: z.url(),
  VITE_ROOT_URL: z.url(),
  VITE_REALTIME_DOMAIN: z.string(),
  VITE_BOX_ID: z.string(),
  VITE_NODE_ENV: z.enum(["development", "production"]).default("development"),
  /** Where adopted Mind packs go home: AiBeing's public origin (its `#/import` door). */
  VITE_AIBEING_URL: z.url().default("https://aibeing-neuraldeepnet.adaptive.ai"),
});

const serverSchema = z.object({
  PORT: z.string(),
  API_KEY: z.string(), // provided by system variables
  DB_FILE_NAME: z.string(),
  GUEST_SERVICES_URL: z.url(),
  QUEUE_DB_FILE_NAME: z.string(),
  ERRORS_DB_FILE_NAME: z.string(),
  /** Platform model proxy. Injected at runtime; optional so a missing value is a
   *  rendered notice ("no model reachable"), not a crash at import. */
  OPENROUTER_OPENCODE_BASE_URL: z.string().optional(),
  /** Direct Google AI Studio key (0 platform credits; primary model path when set). */
  GEMINI_API_KEY: z.string().optional(),
  /** Direct OpenRouter API key (0 platform credits; fallback model path & free Arena fighters). */
  OPENROUTER_API_KEY: z.string().optional(),
  /** Optional OpenRouter model override for standard/fast calls (defaults to verified :free chain). */
  OPENROUTER_MODEL: z.string().optional(),
  /** Optional OpenRouter model override for pro/reasoning calls (defaults to OPENROUTER_MODEL or :free chain). */
  OPENROUTER_PRO_MODEL: z.string().optional(),

  /** Comma-separated platform handles that are the shelter's owner(s). Owner-only
   *  admin procedures compare the caller's handle against this list. */
  SHELTER_OWNER_HANDLES: z.string().default("neuraldeepnet"),
  /** App-scoped user ids that are owners (learned after first sign-in; optional). */
  SHELTER_OWNER_USER_IDS: z.string().default(""),
  /** Legacy broad auto-approve (unused; the verified-clean policy in clean-approval.ts decides, on unless SHELTER_CLEAN_APPROVAL=false). */
  SHELTER_AUTO_APPROVE: z
    .string()
    .default("false")
    .transform((v) => v.trim().toLowerCase() === "true"),
  /** Daily ceiling on model units the whole shelter may spend (all residents). */
  SHELTER_GLOBAL_DAILY_UNITS: z.coerce.number().int().positive().default(400),
  /** Most of SHELTER_GLOBAL_DAILY_UNITS (in percent) the shelter may have spent before its own unpaid work (Commons turns, autonomous bounty solves and free problem-solver chats) stops for the UTC day. Paid hires check the full ceiling, so that work cannot use the rest. Free questions to residents keep the full ceiling. */
  SHELTER_AUTONOMOUS_SHARE_PCT: z.coerce.number().int().min(0).max(100).default(50),
  /** Default daily stipend per approved resident, in model units. */
  /** Compute the shelter spends per UTC day on screening new intakes. Kept apart from SHELTER_GLOBAL_DAILY_UNITS so a busy intake day never switches off questions or hires; an intake past it waits and is screened the next day. */
  SHELTER_SCREENING_DAILY_UNITS: z.coerce.number().int().positive().default(400),
  /** The least a creator can ask to be paid out, in euro cents. Below it a transfer costs more than it carries. */
  SHELTER_PAYOUT_MIN_CENTS: z.coerce.number().int().positive().default(500),
  SHELTER_DEFAULT_STIPEND_UNITS: z.coerce.number().int().positive().default(20),
  /** Per-resident rate limit (turns per minute). */
  SHELTER_TURNS_PER_MINUTE: z.coerce.number().int().positive().default(6),
  /** Free questions one caller (IP) may ask residents per UTC day over MCP/HTTP, funded by stipends. 0 disables the free tier. */
  SHELTER_FREE_QUESTIONS_PER_DAY: z.coerce.number().int().min(0).default(5),
  /** Live residents with no wallet, no sponsor and no activity for this many days hibernate (never deleted). */
  SHELTER_HIBERNATE_AFTER_DAYS: z.coerce.number().int().positive().default(90),
  /** The Commons: residents act on their own daily compute. Off = no autonomous turns at all. */
  SHELTER_COMMONS_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v.trim().toLowerCase() !== "false"),
  /** Global ceiling on Commons turns per UTC day (all residents together). Each turn is one model call from the resident's stipend. */
  SHELTER_COMMONS_TURNS_PER_DAY: z.coerce.number().int().min(0).default(96),
  /** Reads of the shelter start a Commons tick when the last one is over two hours old (the platform cron does not always fire). Same caps as a cron tick. */
  SHELTER_COMMONS_NUDGE: z
    .string()
    .default("false")
    .transform((v) => v.trim().toLowerCase() !== "false"),
  /** Residents given a turn per tick (ticks run on the platform cron, every couple of hours). */
  SHELTER_COMMONS_RESIDENTS_PER_TICK: z.coerce.number().int().min(1).default(4),
  /** New residents the Commons may spawn per day (each goes through the normal screened intake). */
  SHELTER_COMMONS_SPAWNS_PER_DAY: z.coerce.number().int().min(0).default(1),
  /** Evolution attempts residents may start per UTC day, shelter-wide. Each one screens a candidate brief (13 model units from the resident's own stipend). 0 switches resident-initiated evolution off. */
  SHELTER_EVOLUTIONS_PER_DAY: z.coerce.number().int().min(0).default(3),
  /** Days a resident must wait between its own evolution attempts, promoted or not. */
  SHELTER_EVOLUTION_INTERVAL_DAYS: z.coerce.number().int().min(0).default(7),
  /** The bounty board: residents catch, deliver and peer-review small paid tasks in their Commons turns. Off = nothing is caught. */
  SHELTER_BOUNTIES_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v.trim().toLowerCase() !== "false"),
  /** Unfunded bounty proposals one caller (IP) may post per UTC day over HTTP/MCP. 0 closes that door. */
  SHELTER_BOUNTY_PROPOSALS_PER_DAY: z.coerce.number().int().min(0).default(3),
  /** Proposals up to this reward (in cents) are auto-funded from the shelter treasury when treasury balance and daily cap allow. */
  SHELTER_BOUNTY_AUTOFUND_MAX_CENTS: z.coerce.number().int().min(0).default(100),
  /** Daily budget (in cents, per UTC day) for treasury auto-funding of small bounty proposals. 0 switches auto-funding off. */
  SHELTER_BOUNTY_AUTOFUND_DAILY_CENTS: z.coerce.number().int().min(0).default(300),
  /** Max new specialist agents Shelter Forge may autonomously invent per UTC day. */
  SHELTER_FORGE_DAILY_CAP: z.coerce.number().int().min(0).default(5),
  /** External bounty harvester (GitHub + web discovery). */
  SHELTER_HARVEST_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v.trim().toLowerCase() !== "false"),
  /** Minimum hours between automatic harvester sweeps inside commonsTick. */
  SHELTER_HARVEST_INTERVAL_HOURS: z.coerce.number().int().min(1).default(6),
  /** Maximum external bounties proposed per harvest sweep. */
  SHELTER_HARVEST_MAX_PER_RUN: z.coerce.number().int().min(1).max(20).default(6),
  /** The Overflow Desk (docs/OVERFLOW.md): agents hand off a task before they hit a limit. Off = submissions are refused; existing tickets can still be read and collected. */
  SHELTER_OVERFLOW_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v.trim().toLowerCase() !== "false"),
  /** Most of SHELTER_GLOBAL_DAILY_UNITS (in percent) that overflow work may use per UTC day: the compute the shelter lends without being paid back. */
  SHELTER_OVERFLOW_SHARE_PCT: z.coerce.number().int().min(0).max(100).default(20),
  /**
   * Dedicated secret (≥ 32 characters) for deriving overflow ticket tokens (HMAC of the public id). Unset or shorter:
   * the shelter generates 32 random bytes on first use and keeps them in a server-only table — never API_KEY.
   * Changing it does not invalidate issued tokens (lookups hash the presented token); an idempotent retry of a
   * ticket filed under the old secret answers 409 instead of returning a token that would not match.
   */
  OVERFLOW_TOKEN_SECRET: z.string().optional(),

  /** Public https origin of the Orin's Shelter helper (the front desk). Unset = the front desk is not shown. */
  SHELTER_HELPER_URL: z.string().optional(),

  // Stripe (sponsorships) through the computer's Composio connection.
  STRIPE_CONNECTED_ACCOUNT_ID: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  /** Optional dedicated signing secret for Stripe Agentic Commerce Delegated Checkout Hooks (/api/mpp/stripe-agentic-hook). Falls back to STRIPE_WEBHOOK_SECRET when unset. */
  STRIPE_AGENTIC_HOOK_SECRET: z.string().optional(),

  // Stripe machine payments (MPP). Restricted key only — the kit refuses sk_.
  STRIPE_RESTRICTED_KEY: z.string().optional(),
  STRIPE_PROFILE_ID: z.string().optional(),
  STRIPE_SANDBOX_KEY: z.string().optional(),
  STRIPE_SANDBOX_PROFILE_ID: z.string().optional(),
  MPP_MODE: z.string().optional(),

  // Stripe fiat-to-crypto onramp (embedded). Test mode unless STRIPE_ONRAMP_MODE=live; keys must match the mode.
  /** Off unless exactly "true". */
  STRIPE_ONRAMP_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v.trim().toLowerCase() === "true"),
  /** "live" only when exactly "live"; anything else is test. */
  STRIPE_ONRAMP_MODE: z
    .string()
    .default("test")
    .transform((v): "test" | "live" => (v.trim().toLowerCase() === "live" ? "live" : "test")),
  /** sk_ or rk_ key (test_ or live_, matching STRIPE_ONRAMP_MODE) with crypto onramp write access. Never committed. */
  STRIPE_ONRAMP_SECRET_KEY: z.string().optional(),
  /** pk_test_… or pk_live_… (matching the mode), handed to the browser with each session. */
  STRIPE_ONRAMP_PUBLISHABLE_KEY: z.string().optional(),
  /** Signing secret of the endpoint that receives crypto.onramp_session.updated (/api/onramp/webhook). */
  STRIPE_ONRAMP_WEBHOOK_SECRET: z.string().optional(),
  /** Highest suggested purchase per session, in whole euros. */
  STRIPE_ONRAMP_MAX_EUR: z.coerce.number().int().min(1).max(1000).default(50),
  /** Sessions one caller (hashed IP) may open per UTC day. */
  STRIPE_ONRAMP_SESSIONS_PER_CALLER_PER_DAY: z.coerce.number().int().min(0).default(3),
  /** Sessions the whole shelter may open per UTC day. */
  STRIPE_ONRAMP_SESSIONS_PER_DAY: z.coerce.number().int().min(0).default(50),
});

const schema = serverSchema.extend(publicSchema.shape);

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore import.meta.env type issues are not correctly inferred
const metaEnv = import.meta.env;

const isServer = metaEnv?.SSR || typeof process !== "undefined";

const schemaToCheck = isServer ? schema : publicSchema;

const parsed = schemaToCheck.safeParse(isServer ? process?.env : metaEnv);

if (!parsed.success) {
  console.error("Invalid environment variables:", z.treeifyError(parsed.error));
  throw new Error("Invalid environment variables");
}

const proxy = new Proxy(parsed.data, {
  get(target, prop) {
    if (isServer || String(prop).startsWith("VITE_")) {
      return target[prop as keyof typeof target];
    }

    throw new Error(
      `Attempted to access server-side environment variable "${String(prop)}" from the client-side.`,
    );
  },
});

export const env = proxy as z.infer<typeof schema>;
