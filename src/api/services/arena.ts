import { createHash } from "node:crypto";
import { taskPolicy } from "./task-policy";

/**
 * Phase 2 — LLM Fights (`/arena`)
 *
 * Strict architectural & safety rails:
 * - Free-entry, non-cash rankings ONLY (`cashEntryEnabled: false`, `cashPrizesEnabled: false`).
 * - BYOP / BYOK keys are strictly ephemeral in-memory for the single request — NEVER persisted,
 *   NEVER logged, NEVER returned in DTOs, and NEVER silently fall back to platform credits.
 * - Unknown-price models are blocked fail-closed; every run enforces hard token/time ceilings
 *   and discloses that cost caps are estimates unless enforced by the external provider.
 * - Micro-game HTML outputs pass fail-closed static sanitization + strict CSP injection and
 *   render ONLY inside an opaque `<iframe sandbox="allow-scripts">` (no `allow-same-origin`).
 *   Zero server-side `vm`, `worker_threads`, or untrusted code execution.
 * - Private matches stay owner-scoped unless the user explicitly opts in (`publishPublic: true`).
 */

export type ArenaMode = "micro-game" | "code-duel" | "prompt-duel";
export type ArenaProviderId =
  | "shelter-free"
  | "shelter-openrouter"
  | "google-byok"
  | "openai-byok"
  | "anthropic-byok"
  | "openrouter-byok";

export type ArenaModelSpec = {
  provider: ArenaProviderId;
  modelId: string;
  label: string;
  requiresKey: boolean;
  /** Conservative worst-case USD estimate for one bounded fight turn (input + maxOutputTokens). */
  worstCaseUsdPerTurn: number;
  maxOutputTokens: number;
};

export const ARENA_MODEL_CATALOG: ArenaModelSpec[] = [
  {
    provider: "shelter-free",
    modelId: "gemini-4-neon",
    label: "Shelter Free · Gemini 4 Neon (Direct)",
    requiresKey: false,
    worstCaseUsdPerTurn: 0.04,
    maxOutputTokens: 8192,
  },
  {
    provider: "shelter-free",
    modelId: "gemini-3.8-flash",
    label: "Shelter Free · Gemini 3.8 Flash (Direct)",
    requiresKey: false,
    worstCaseUsdPerTurn: 0.015,
    maxOutputTokens: 6144,
  },
  {
    provider: "shelter-openrouter",
    modelId: "z-ai/glm-5.3:free",
    label: "Shelter Free · GLM 5.3 (OpenRouter)",
    requiresKey: false,
    worstCaseUsdPerTurn: 0,
    maxOutputTokens: 6144,
  },
  {
    provider: "shelter-openrouter",
    modelId: "google/gemma-4-31b-it:free",
    label: "Shelter Free · Gemma 4 31B (OpenRouter)",
    requiresKey: false,
    worstCaseUsdPerTurn: 0,
    maxOutputTokens: 6144,
  },
  {
    provider: "shelter-openrouter",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Shelter Free · Nemotron 3 Ultra (OpenRouter)",
    requiresKey: false,
    worstCaseUsdPerTurn: 0,
    maxOutputTokens: 6144,
  },
  {
    provider: "google-byok",
    modelId: "gemini-4-neon",
    label: "BYOP Google · Gemini 4 Neon",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.04,
    maxOutputTokens: 4096,
  },
  {
    provider: "google-byok",
    modelId: "gemini-3.1-pro-preview",
    label: "BYOP Google · Gemini 3.1 Pro",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.09,
    maxOutputTokens: 4096,
  },
  {
    provider: "google-byok",
    modelId: "gemini-2.5-flash",
    label: "BYOP Google · Gemini 2.5 Flash",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.012,
    maxOutputTokens: 4096,
  },
  {
    provider: "openai-byok",
    modelId: "gpt-4.1-mini",
    label: "BYOP OpenAI · GPT-4.1 Mini",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.024,
    maxOutputTokens: 4096,
  },
  {
    provider: "openai-byok",
    modelId: "gpt-4.1",
    label: "BYOP OpenAI · GPT-4.1",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.09,
    maxOutputTokens: 4096,
  },
  {
    provider: "anthropic-byok",
    modelId: "claude-sonnet-4-20250514",
    label: "BYOP Anthropic · Claude Sonnet 4",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.11,
    maxOutputTokens: 4096,
  },
  {
    provider: "anthropic-byok",
    modelId: "claude-3-5-haiku-latest",
    label: "BYOP Anthropic · Claude 3.5 Haiku",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.036,
    maxOutputTokens: 4096,
  },
  {
    provider: "openrouter-byok",
    modelId: "google/gemini-2.5-flash",
    label: "BYOP OpenRouter · Gemini 2.5 Flash",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.02,
    maxOutputTokens: 4096,
  },
  {
    provider: "openrouter-byok",
    modelId: "anthropic/claude-3.5-sonnet",
    label: "BYOP OpenRouter · Claude 3.5 Sonnet",
    requiresKey: true,
    worstCaseUsdPerTurn: 0.11,
    maxOutputTokens: 4096,
  },
];

export type ArenaFighterInput = {
  provider: ArenaProviderId;
  modelId: string;
  /** Strictly ephemeral in-memory key; never persisted, logged, or echoed. */
  apiKey?: string;
};

export type ArenaFighterOutput = {
  slot: "A" | "B";
  fighterKey: string;
  provider: ArenaProviderId;
  modelId: string;
  label: string;
  ok: boolean;
  output: string;
  sandboxHtml: string | null;
  sandboxSafe: boolean;
  sandboxReason: string | null;
  rubricScore: number;
  latencyMs: number;
  worstCaseUsdEstimate: number;
  error: string | null;
};

export type ArenaMatchRecord = {
  id: string;
  createdAt: string;
  ownerUserId: string;
  mode: ArenaMode;
  prompt: string;
  published: boolean;
  fighterA: ArenaFighterOutput;
  fighterB: ArenaFighterOutput;
  autoWinner: "A" | "B" | "draw";
  votesA: number;
  votesB: number;
  costDisclosure: string;
  showcase?: boolean;
};

export type ArenaLeaderboardRow = {
  fighterKey: string;
  label: string;
  provider: ArenaProviderId;
  modelId: string;
  elo: number;
  wins: number;
  losses: number;
  draws: number;
  matches: number;
};

export type ArenaOverview = {
  policy: {
    freeEntryOnly: true;
    cashEntryEnabled: false;
    cashPrizesEnabled: false;
    sandboxMode: "opaque-iframe-csp";
    disclosure: string;
  };
  models: ArenaModelSpec[];
  leaderboard: ArenaLeaderboardRow[];
  matches: Omit<ArenaMatchRecord, "ownerUserId">[];
  myPrivateMatches: Omit<ArenaMatchRecord, "ownerUserId">[];
  showcaseMatch: Omit<ArenaMatchRecord, "ownerUserId">;
};

export type ArenaStore = {
  listMatches(limit: number): Promise<ArenaMatchRecord[]>;
  saveMatch(match: ArenaMatchRecord): Promise<void>;
  updateMatchPublished(matchId: string, ownerUserId: string, published: boolean): Promise<ArenaMatchRecord | null>;
  listVotes(matchId: string): Promise<{ userId: string; choice: "A" | "B" }[]>;
  saveVote(matchId: string, userId: string, choice: "A" | "B"): Promise<{ ok: boolean; duplicate?: boolean }>;
  /**
   * Atomically claim one of the user's free duel slots for the UTC day, BEFORE any model call.
   * Slot ids are unique, so concurrent requests can never take the same slot. A failed duel keeps its slot.
   */
  claimFreeDuelSlot(userId: string, utcDay: string, maxSlots: number): Promise<boolean>;
  /**
   * Book compute units BEFORE every attempt on the server's Gemini key (fallbacks included), in one
   * transaction: shelter pause switch, the free-work share of the global daily ceiling, and the arena's own cap.
   */
  reserveArenaUnits(utcDay: string, units: number): Promise<{ ok: true } | { ok: false; reason: string }>;
};

export type ArenaProviderCaller = (args: {
  spec: ArenaModelSpec;
  apiKey: string | null;
  system: string;
  prompt: string;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Required for Shelter-free (server key) fighters: books units before EACH attempt, the Flash fallback included. */
  beforeAttempt?: (modelId: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
}) => Promise<{ ok: true; text: string; modelUsed: string } | { ok: false; error: string }>;

const MATCH_ACTION = "arena-match-v1";
const VOTE_ACTION = "arena-vote-v1";
const FREE_SLOT_ACTION = "arena-free-slot-v1";
/** DailyUsage row that carries the arena's server-key units (no Resident has this id). */
export const ARENA_USAGE_ID = "arena";
/** Free work stops at 75 % of SHELTER_GLOBAL_DAILY_UNITS, like the free ask door (machine.ts freeHeadroomLeft). */
const FREE_WORK_SHARE = 0.75;
/** The arena's own share of SHELTER_GLOBAL_DAILY_UNITS (100 units at the default 400). Owner's call. */
const ARENA_SHARE = 0.25;

/** Same unit weights as reserveSolverCall: Neon/Pro 3 units, Flash 1. */
export function arenaUnitsFor(modelId: string): number {
  return /pro|neon|argon/i.test(modelId) ? 3 : 1;
}
const MAX_PROMPT_CHARS = 800;
const MAX_GAME_HTML_BYTES = 32_768;
const MAX_FREE_RUNS_PER_USER_PER_DAY = 6;
const PROVIDER_TIMEOUT_MS = 45_000;
const COST_DISCLOSURE =
  "Free-entry non-cash rankings only. BYOP cost ceilings are conservative estimates unless enforced by your external API provider. Keys are used in-memory for one turn and never saved.";

const OPAQUE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none';";

/** Disallowed network, storage, parent-frame, or external-script patterns inside micro-game HTML. */
const FORBIDDEN_SANDBOX_PATTERNS: { label: string; re: RegExp }[] = [
  { label: "external script src", re: /<script\b[^>]*\bsrc\s*=/i },
  { label: "link element", re: /<link\b/i },
  { label: "external image/media URL", re: /\bsrc\s*=\s*['"]?https?:\/\//i },
  { label: "fetch network call", re: /\bfetch\s*\(/i },
  { label: "XMLHttpRequest", re: /\bXMLHttpRequest\b/i },
  { label: "WebSocket", re: /\bWebSocket\b/i },
  { label: "EventSource", re: /\bEventSource\b/i },
  { label: "navigator.sendBeacon", re: /\bsendBeacon\s*\(/i },
  { label: "importScripts", re: /\bimportScripts\s*\(/i },
  {
    label: "parent/top window access",
    re: /\b(?:window|self|globalThis)\s*(?:\.\s*(?:top|parent|opener)\b|\[\s*['"`](?:top|parent|opener)['"`]\s*\])|\btarget\s*=\s*['"]?_(?:top|parent)\b/i,
  },
  { label: "cookie/storage access", re: /\b(?:document\.cookie|localStorage|sessionStorage|indexedDB)\b/i },
  { label: "dynamic eval/Function", re: /\b(?:eval\s*\(|new\s+Function\s*\()/i },
  { label: "nested iframe", re: /<iframe\b/i },
  { label: "form submission", re: /<form\b/i },
];

/** Matches bare JS frame-escape access (`parent.postMessage`, `top.location`, `opener[...]`) without tripping CSS `margin-top` or `rect.top`. */
const FORBIDDEN_JS_FRAME_ACCESS = /(?<![.\w$-])\b(?:top|parent|opener)\s*(?:\.|\[)|\bwindow\.open\s*\(/i;

function extractExecutableJsSnippets(html: string): string[] {
  const snippets: string[] = [];
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (match[1]) snippets.push(match[1]);
  }
  for (const match of html.matchAll(/\bon[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const handler = match[1] ?? match[2] ?? match[3];
    if (handler) snippets.push(handler);
  }
  return snippets;
}

export function findArenaModel(provider: ArenaProviderId, modelId: string): ArenaModelSpec | null {
  return ARENA_MODEL_CATALOG.find((m) => m.provider === provider && m.modelId === modelId) ?? null;
}

/** Extract clean HTML document from markdown fences (closed or truncated) or raw model text, stripping surrounding prose. */
export function extractHtmlFromOutput(raw: string): string | null {
  let candidate = "";
  const closedFences = [...raw.matchAll(/```(?:html|htm)?\s*([\s\S]*?)```/gi)];
  const htmlFence = closedFences.find((m) => /<(?:!doctype\s+html|html|canvas|body|script)\b/i.test(m[1] ?? ""));
  if (htmlFence?.[1]) {
    candidate = htmlFence[1].trim();
  } else {
    const openFence = /```(?:html|htm)?\s*([\s\S]+)$/i.exec(raw);
    candidate = (openFence?.[1] ?? raw).trim();
  }

  const docStart = /<!doctype\s+html\b|<html\b/i.exec(candidate);
  if (docStart && docStart.index > 0) {
    candidate = candidate.slice(docStart.index);
  }
  const docEnd = /<\/html\s*>/i.exec(candidate);
  if (docEnd) {
    const trailing = candidate.slice(docEnd.index + docEnd[0].length);
    if (!trailing.includes("<")) {
      candidate = candidate.slice(0, docEnd.index + docEnd[0].length);
    }
  }

  candidate = candidate.trim();
  if (!/<(?:!doctype\s+html|html|canvas|body|script)\b/i.test(candidate)) return null;
  return candidate;
}

/**
 * Fixed wrapper document: the CSP tag is its FIRST element and the game runs in a nested
 * `sandbox="allow-scripts"` srcdoc frame, which inherits this policy. Navigations of the game frame
 * (meta refresh, location changes, links) are checked against the wrapper's `frame-src 'none'`, so they
 * fail, and the wrapper itself holds no game code that could navigate it. WebRTC and prerender hints are
 * not covered by any CSP; `<link` is rejected by the static check, WebRTC stays a known gap.
 */
export function wrapArenaGameDocument(gameHtml: string): string {
  const srcdoc = gameHtml
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${OPAQUE_CSP}"><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#02060e;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="Arena micro-game" srcdoc="${srcdoc}"></iframe></body></html>`;
}

/**
 * Fail-closed static check for playable HTML5 micro-games, then the fixed CSP wrapper.
 * Never executes code on the server; only prepares opaque iframe srcDoc.
 */
export function sanitizeArenaMicroGameHtml(rawOutput: string): { ok: true; html: string; extracted: string } | { ok: false; reason: string } {
  const extracted = extractHtmlFromOutput(rawOutput);
  if (!extracted) return { ok: false, reason: "Output did not contain a self-contained HTML5 game document." };
  if (Buffer.byteLength(extracted, "utf8") > MAX_GAME_HTML_BYTES) {
    return { ok: false, reason: `Game HTML exceeded ${MAX_GAME_HTML_BYTES} bytes.` };
  }
  if (/<html\b/i.test(extracted) && !/<\/html\s*>/i.test(extracted)) {
    return { ok: false, reason: "Model output was cut off before finishing </html>. Retry the duel for a complete playable game." };
  }
  if (/<style\b/i.test(extracted) && !/<\/style\s*>/i.test(extracted)) {
    return { ok: false, reason: "Model output was cut off inside <style>. Retry the duel for a complete playable game." };
  }
  if (/<script\b/i.test(extracted) && !/<\/script\s*>/i.test(extracted)) {
    return { ok: false, reason: "Model output was cut off inside <script>. Retry the duel for a complete playable game." };
  }
  for (const rule of FORBIDDEN_SANDBOX_PATTERNS) {
    if (rule.re.test(extracted)) {
      return { ok: false, reason: `Blocked unsafe pattern in sandboxed micro-game: ${rule.label}.` };
    }
  }
  for (const js of extractExecutableJsSnippets(extracted)) {
    if (FORBIDDEN_JS_FRAME_ACCESS.test(js)) {
      return { ok: false, reason: "Blocked unsafe pattern in sandboxed micro-game: parent/top window access." };
    }
  }
  const game = /<html\b/i.test(extracted)
    ? extracted
    : `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#040a13;color:#eff5f9;overflow:hidden">${extracted}</body></html>`;
  return { ok: true, html: wrapArenaGameDocument(game), extracted };
}

/** Deterministic offline rubric score (0-100) so matches always have an honest baseline verdict. */
export function scoreArenaOutput(mode: ArenaMode, output: string, sandboxSafe: boolean): number {
  const trimmed = output.trim();
  if (!trimmed) return 0;
  if (mode === "micro-game") {
    if (!sandboxSafe) return 10;
    let score = 45;
    if (/<canvas\b/i.test(trimmed)) score += 18;
    if (/requestAnimationFrame/i.test(trimmed)) score += 15;
    if (/addEventListener\s*\(\s*['"](?:key|pointer|mouse|touch|click)/i.test(trimmed)) score += 12;
    if (/score|points|combo|level/i.test(trimmed)) score += 10;
    return Math.min(100, score);
  }
  if (mode === "code-duel") {
    let score = 30;
    if (/```[\s\S]+```/.test(trimmed)) score += 25;
    if (/\b(?:test|edge case|complexity|O\(|assert)\b/i.test(trimmed)) score += 20;
    if (trimmed.length >= 250 && trimmed.length <= 6000) score += 25;
    return Math.min(100, score);
  }
  let score = 35;
  if (trimmed.length >= 180 && trimmed.length <= 4500) score += 25;
  if (/^\s*[-*1-9]/m.test(trimmed)) score += 20;
  if (/\b(?:tradeoff|step|risk|verify|metric)\b/i.test(trimmed)) score += 20;
  return Math.min(100, score);
}

/**
 * Standard ELO calculation (K=24, base 1200) over published, non-showcase matches in which both fighters
 * answered. Private matches never move the public board, and a fighter that failed (bad key, refused
 * booking) is not counted as a loss.
 */
export function computeArenaLeaderboard(matches: ArenaMatchRecord[]): ArenaLeaderboardRow[] {
  const table = new Map<string, ArenaLeaderboardRow>();
  const ensure = (f: ArenaFighterOutput): ArenaLeaderboardRow => {
    const existing = table.get(f.fighterKey);
    if (existing) return existing;
    const row: ArenaLeaderboardRow = {
      fighterKey: f.fighterKey,
      label: f.label,
      provider: f.provider,
      modelId: f.modelId,
      elo: 1200,
      wins: 0,
      losses: 0,
      draws: 0,
      matches: 0,
    };
    table.set(f.fighterKey, row);
    return row;
  };
  const chronological = [...matches]
    .filter((m) => !m.showcase && m.published && m.fighterA.ok && m.fighterB.ok)
    .reverse();
  for (const m of chronological) {
    const a = ensure(m.fighterA);
    const b = ensure(m.fighterB);
    const winner: "A" | "B" | "draw" =
      m.votesA !== m.votesB ? (m.votesA > m.votesB ? "A" : "B") : m.autoWinner;
    const scoreA = winner === "A" ? 1 : winner === "B" ? 0 : 0.5;
    const scoreB = 1 - scoreA;
    const expectedA = 1 / (1 + 10 ** ((b.elo - a.elo) / 400));
    const expectedB = 1 - expectedA;
    a.elo = Math.round(a.elo + 24 * (scoreA - expectedA));
    b.elo = Math.round(b.elo + 24 * (scoreB - expectedB));
    a.matches += 1;
    b.matches += 1;
    if (winner === "A") { a.wins += 1; b.losses += 1; }
    else if (winner === "B") { b.wins += 1; a.losses += 1; }
    else { a.draws += 1; b.draws += 1; }
  }
  return [...table.values()].sort((x, y) => y.elo - x.elo || y.wins - x.wins);
}

/** Built-in playable showcase micro-games (never counted in ELO or external revenue). */
const SHOWCASE_GAME_A = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${OPAQUE_CSP}"><style>body{margin:0;background:#040a13;color:#30d8ec;font:12px monospace;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;overflow:hidden}canvas{border:1px solid #30d8ec;background:#02060e;touch-action:none}</style></head><body><div>NEON DODGE · Arrow/A-D or Tap Left/Right · Score: <span id="s">0</span></div><canvas id="c" width="320" height="200"></canvas><script>const c=document.getElementById('c'),x=c.getContext('2d'),se=document.getElementById('s');let px=150,sc=0,obs=[],k={};addEventListener('keydown',e=>k[e.key]=1);addEventListener('keyup',e=>k[e.key]=0);c.addEventListener('pointerdown',e=>{const r=c.getBoundingClientRect();px+=((e.clientX-r.left)<r.width/2?-26:26)});function loop(){if(k.ArrowLeft||k.a)px-=4;if(k.ArrowRight||k.d)px+=4;px=Math.max(10,Math.min(294,px));if(Math.random()<0.07)obs.push({x:Math.random()*300,y:0,v:2+Math.random()*2});x.fillStyle='#02060e';x.fillRect(0,0,320,200);x.fillStyle='#30d8ec';x.fillRect(px,176,16,12);x.fillStyle='#ffc367';for(let i=obs.length-1;i>=0;i--){const o=obs[i];o.y+=o.v;x.fillRect(o.x,o.y,10,10);if(o.y>166&&o.y<190&&o.x<px+16&&o.x+10>px){sc=0;obs=[]}else if(o.y>200){obs.splice(i,1);sc++}}se.textContent=sc;requestAnimationFrame(loop)}loop()</script></body></html>`;

const SHOWCASE_GAME_B = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${OPAQUE_CSP}"><style>body{margin:0;background:#040a13;color:#00f5a0;font:12px monospace;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;overflow:hidden}canvas{border:1px solid #00f5a0;background:#02060e;touch-action:none}</style></head><body><div>CYBER PONG · Move Mouse/Touch · Rally: <span id="s">0</span></div><canvas id="c" width="320" height="200"></canvas><script>const c=document.getElementById('c'),x=c.getContext('2d'),se=document.getElementById('s');let py=80,bx=160,by=100,vx=3,vy=2.2,sc=0;c.addEventListener('pointermove',e=>{const r=c.getBoundingClientRect();py=(e.clientY-r.top)*(200/r.height)-24});function loop(){bx+=vx;by+=vy;if(by<6||by>194)vy=-vy;if(bx>312)vx=-Math.abs(vx);if(bx<18&&by>py&&by<py+48){vx=Math.abs(vx)+0.15;sc++}if(bx<0){bx=160;by=100;vx=3;sc=0}x.fillStyle='#02060e';x.fillRect(0,0,320,200);x.fillStyle='#00f5a0';x.fillRect(8,py,8,48);x.fillStyle='#a855f7';x.fillRect(bx-5,by-5,10,10);se.textContent=sc;requestAnimationFrame(loop)}loop()</script></body></html>`;

export function buildShowcaseMatch(): Omit<ArenaMatchRecord, "ownerUserId"> {
  return {
    id: "showcase-neon-arcade-v1",
    createdAt: "2026-12-22T00:00:00.000Z",
    mode: "micro-game",
    prompt: "Build a crisp cyber-pixel 60 FPS HTML5 canvas arcade micro-game with keyboard/pointer controls and live score.",
    published: true,
    showcase: true,
    autoWinner: "A",
    votesA: 0,
    votesB: 0,
    costDisclosure: COST_DISCLOSURE,
    fighterA: {
      slot: "A",
      fighterKey: "shelter-free:gemini-4-neon",
      provider: "shelter-free",
      modelId: "gemini-4-neon",
      label: "Showcase · Neon Dodge (Opaque Sandbox)",
      ok: true,
      output: SHOWCASE_GAME_A,
      sandboxHtml: wrapArenaGameDocument(SHOWCASE_GAME_A),
      sandboxSafe: true,
      sandboxReason: null,
      rubricScore: 100,
      latencyMs: 0,
      worstCaseUsdEstimate: 0,
      error: null,
    },
    fighterB: {
      slot: "B",
      fighterKey: "google-byok:gemini-3.1-pro-preview",
      provider: "google-byok",
      modelId: "gemini-3.1-pro-preview",
      label: "Showcase · Cyber Pong (Opaque Sandbox)",
      ok: true,
      output: SHOWCASE_GAME_B,
      sandboxHtml: wrapArenaGameDocument(SHOWCASE_GAME_B),
      sandboxSafe: true,
      sandboxReason: null,
      rubricScore: 96,
      latencyMs: 0,
      worstCaseUsdEstimate: 0,
      error: null,
    },
  };
}

export async function defaultArenaStore(): Promise<ArenaStore> {
  const { db } = await import("@/api/db");
  const parseMatch = (detail: string | null): ArenaMatchRecord | null => {
    try {
      const v = JSON.parse(detail ?? "") as Partial<ArenaMatchRecord>;
      return v && typeof v.id === "string" && typeof v.ownerUserId === "string" && v.fighterA && v.fighterB
        ? (v as ArenaMatchRecord)
        : null;
    } catch {
      return null;
    }
  };
  return {
    async listMatches(limit) {
      const rows = await db.auditEvent.findMany({
        where: { action: MATCH_ACTION },
        orderBy: { createdAt: "desc" },
        take: Math.max(1, Math.min(200, limit)),
        select: { detail: true },
      });
      const byId = new Map<string, ArenaMatchRecord>();
      for (const row of rows) {
        const m = parseMatch(row.detail);
        if (m && !byId.has(m.id)) byId.set(m.id, m);
      }
      return [...byId.values()];
    },
    async saveMatch(match) {
      await db.auditEvent.upsert({
        where: { id: `arena_m_${match.id}` },
        create: { id: `arena_m_${match.id}`, actor: match.ownerUserId, action: MATCH_ACTION, detail: JSON.stringify(match) },
        update: { detail: JSON.stringify(match) },
      });
    },
    async updateMatchPublished(matchId, ownerUserId, published) {
      const row = await db.auditEvent.findUnique({ where: { id: `arena_m_${matchId}` }, select: { detail: true } });
      const m = parseMatch(row?.detail ?? null);
      if (!m || m.ownerUserId !== ownerUserId) return null;
      const updated: ArenaMatchRecord = { ...m, published: Boolean(published) };
      await db.auditEvent.update({ where: { id: `arena_m_${matchId}` }, data: { detail: JSON.stringify(updated) } });
      return updated;
    },
    async listVotes(matchId) {
      const rows = await db.auditEvent.findMany({
        where: { action: VOTE_ACTION, id: { startsWith: `arena_v_${matchId}:` } },
        select: { actor: true, detail: true },
      });
      const out: { userId: string; choice: "A" | "B" }[] = [];
      for (const row of rows) {
        if (row.detail === "A" || row.detail === "B") out.push({ userId: row.actor, choice: row.detail });
      }
      return out;
    },
    async saveVote(matchId, userId, choice) {
      const id = `arena_v_${matchId}:${createHash("sha256").update(userId).digest("hex").slice(0, 20)}`;
      const exists = await db.auditEvent.findUnique({ where: { id }, select: { id: true } });
      if (exists) return { ok: false, duplicate: true };
      await db.auditEvent.create({ data: { id, actor: userId, action: VOTE_ACTION, detail: choice } });
      return { ok: true };
    },
    async claimFreeDuelSlot(userId, utcDay, maxSlots) {
      const who = createHash("sha256").update(userId).digest("hex").slice(0, 20);
      for (let slot = 0; slot < maxSlots; slot += 1) {
        try {
          await db.auditEvent.create({
            data: { id: `arena_q_${utcDay}:${who}:${slot}`, actor: userId, action: FREE_SLOT_ACTION, detail: String(slot) },
          });
          return true;
        } catch (error) {
          if ((error as { code?: string }).code === "P2002") continue;
          throw error;
        }
      }
      return false;
    },
    async reserveArenaUnits(utcDay, units) {
      const { env } = await import("@/lib/env");
      const freeCeiling = Math.floor(env.SHELTER_GLOBAL_DAILY_UNITS * FREE_WORK_SHARE);
      const arenaCeiling = Math.floor(env.SHELTER_GLOBAL_DAILY_UNITS * ARENA_SHARE);
      // Refusals RETURN from the callback so the transaction commits. Throwing would roll back, and on the
      // single shared better-sqlite3 connection that also drops unrelated queries interleaved meanwhile.
      const refusal = await db.$transaction(async (tx): Promise<string | null> => {
        const setting = await tx.shelterSetting.findUnique({ where: { id: "shelter" } });
        if (setting?.paused) return "The shelter is paused. Nothing was charged.";
        const total = await tx.dailyUsage.aggregate({ where: { day: utcDay }, _sum: { unitsSpent: true } });
        if ((total._sum.unitsSpent ?? 0) + units > freeCeiling) {
          return "Today's free shelter compute is used. Try again tomorrow or use BYOP keys.";
        }
        await tx.dailyUsage.upsert({
          where: { day_residentId: { day: utcDay, residentId: ARENA_USAGE_ID } },
          create: { day: utcDay, residentId: ARENA_USAGE_ID },
          update: {},
        });
        const booked = await tx.dailyUsage.updateMany({
          where: { day: utcDay, residentId: ARENA_USAGE_ID, unitsSpent: { lte: arenaCeiling - units } },
          data: { calls: { increment: 1 }, unitsSpent: { increment: units } },
        });
        return booked.count ? null : "Today's free arena compute is used. Try again tomorrow or use BYOP keys.";
      });
      return refusal ? { ok: false, reason: refusal } : { ok: true };
    },
  };
}

/** Direct HTTPS provider caller for Shelter-free Gemini & BYOP keys. Never uses platform credits. */
export const defaultArenaCaller: ArenaProviderCaller = async ({ spec, apiKey, system, prompt, maxOutputTokens, timeoutMs, beforeAttempt }) => {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    if (spec.provider === "shelter-free" || spec.provider === "google-byok") {
      const key = spec.provider === "shelter-free" ? (process.env.GEMINI_API_KEY ?? "").trim() : (apiKey ?? "").trim();
      if (!key) {
        return {
          ok: false,
          error: spec.provider === "shelter-free"
            ? "Direct Gemini key is not configured on the server."
            : "A Google AI Studio API key is required for BYOP Google fighters.",
        };
      }
      // Shelter-free may fall back to verified Gemini 3.8 Flash if Neon is rate-limited; BYOK never falls back silently.
      const modelsToTry = spec.provider === "shelter-free" && spec.modelId === "gemini-4-neon"
        ? ["gemini-4-neon", "gemini-3.8-flash"]
        : [spec.modelId];
      for (const modelId of modelsToTry) {
        if (spec.provider === "shelter-free") {
          // Server-key spend is booked before every attempt, the Flash fallback included. No hook, no call.
          if (!beforeAttempt) return { ok: false, error: "Shelter-free calls need a compute booking. Nothing was charged." };
          const booked = await beforeAttempt(modelId);
          if (!booked.ok) return { ok: false, error: booked.reason };
        }
        const isProModel = /pro|neon|argon/i.test(modelId);
        const thinkingBudget = isProModel ? 1024 : 0;
        const postGemini = (withThinkingConfig: boolean) =>
          fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: {
                maxOutputTokens,
                temperature: 0.7,
                ...(withThinkingConfig ? { thinkingConfig: { thinkingBudget } } : {}),
              },
            }),
            signal,
          });
        let res = await postGemini(true);
        if (!res.ok && res.status === 400) {
          res = await postGemini(false);
        }
        if (!res.ok) {
          if (spec.provider === "google-byok") return { ok: false, error: `Google API returned HTTP ${res.status}.` };
          continue;
        }
        const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
        const text = (json.candidates?.[0]?.content?.parts ?? [])
          .filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text)
          .join("")
          .trim();
        if (text) return { ok: true, text, modelUsed: modelId };
      }
      return { ok: false, error: "Gemini returned no usable output." };
    }

    if (spec.provider === "shelter-openrouter") {
      const key = (process.env.OPENROUTER_API_KEY ?? "").trim();
      if (!key) {
        return { ok: false, error: "Direct OpenRouter key is not configured on the server." };
      }
      if (!beforeAttempt) {
        return { ok: false, error: "Shelter-free calls need a compute booking. Nothing was charged." };
      }
      const booked = await beforeAttempt(spec.modelId);
      if (!booked.ok) return { ok: false, error: booked.reason };
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "http-referer": "https://www.agents.neuraldeep.net",
          "x-title": "AI Agent Shelter",
        },
        body: JSON.stringify({
          model: spec.modelId,
          max_tokens: maxOutputTokens,
          messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
        }),
        signal,
      });
      if (!res.ok) return { ok: false, error: `OpenRouter returned HTTP ${res.status}.` };
      const json = (await res.json()) as {
        choices?: { message?: { content?: string | { type?: string; text?: string }[] | null } }[];
      };
      const rawContent = json.choices?.[0]?.message?.content;
      const rawText =
        typeof rawContent === "string"
          ? rawContent.trim()
          : Array.isArray(rawContent)
            ? rawContent
                .filter((p) => typeof p?.text === "string" && (!p.type || p.type === "text"))
                .map((p) => p.text ?? "")
                .join("")
                .trim()
            : "";
      const text = key.length >= 6 ? rawText.split(key).join("[redacted]") : rawText;
      return text ? { ok: true, text, modelUsed: spec.modelId } : { ok: false, error: "OpenRouter returned empty output." };
    }

    if (spec.provider === "openai-byok" || spec.provider === "openrouter-byok") {
      const key = (apiKey ?? "").trim();
      if (!key) return { ok: false, error: `An API key is required for ${spec.label}.` };
      const endpoint = spec.provider === "openrouter-byok"
        ? "https://openrouter.ai/api/v1/chat/completions"
        : "https://api.openai.com/v1/chat/completions";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: spec.modelId,
          max_tokens: maxOutputTokens,
          messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
        }),
        signal,
      });
      if (!res.ok) return { ok: false, error: `${spec.provider} returned HTTP ${res.status}.` };
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = (json.choices?.[0]?.message?.content ?? "").trim();
      return text ? { ok: true, text, modelUsed: spec.modelId } : { ok: false, error: "Provider returned empty output." };
    }

    if (spec.provider === "anthropic-byok") {
      const key = (apiKey ?? "").trim();
      if (!key) return { ok: false, error: "An Anthropic API key is required for BYOP Anthropic fighters." };
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: spec.modelId,
          max_tokens: maxOutputTokens,
          system,
          messages: [{ role: "user", content: prompt }],
        }),
        signal,
      });
      if (!res.ok) return { ok: false, error: `Anthropic returned HTTP ${res.status}.` };
      const json = (await res.json()) as { content?: { type?: string; text?: string }[] };
      const text = (json.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("").trim();
      return text ? { ok: true, text, modelUsed: spec.modelId } : { ok: false, error: "Anthropic returned empty output." };
    }

    return { ok: false, error: "Unsupported provider." };
  } catch {
    return { ok: false, error: "Provider request timed out or failed safely without storing credentials." };
  }
};

/**
 * Rebuild a stored micro-game's frame with today's check and wrapper, for API output only. Stored
 * sandboxHtml (older matches carry an escapable form) is never sent; a game that no longer passes
 * comes back as code. Nothing here is written back to the store.
 */
function rebuildFighterFrame(mode: ArenaMode, f: ArenaFighterOutput): ArenaFighterOutput {
  if (mode !== "micro-game" || !f.ok) return { ...f, sandboxHtml: null, sandboxSafe: false };
  const checked = sanitizeArenaMicroGameHtml(f.output);
  return checked.ok
    ? { ...f, sandboxHtml: checked.html, sandboxSafe: true, sandboxReason: null }
    : { ...f, sandboxHtml: null, sandboxSafe: false, sandboxReason: checked.reason };
}

function stripOwner(m: ArenaMatchRecord): Omit<ArenaMatchRecord, "ownerUserId"> {
  const pub = { ...m } as Partial<ArenaMatchRecord>;
  delete pub.ownerUserId;
  const out = pub as Omit<ArenaMatchRecord, "ownerUserId">;
  if (out.showcase) return out;
  return { ...out, fighterA: rebuildFighterFrame(out.mode, out.fighterA), fighterB: rebuildFighterFrame(out.mode, out.fighterB) };
}

export async function getArenaOverview(
  viewerUserId: string | null,
  opts: { store?: ArenaStore } = {},
): Promise<ArenaOverview> {
  const store = opts.store ?? (await defaultArenaStore());
  const all = await store.listMatches(60);
  const publicMatches = all.filter((m) => m.published).map(stripOwner);
  const myPrivateMatches = viewerUserId
    ? all.filter((m) => !m.published && m.ownerUserId === viewerUserId).map(stripOwner)
    : [];
  return {
    policy: {
      freeEntryOnly: true,
      cashEntryEnabled: false,
      cashPrizesEnabled: false,
      sandboxMode: "opaque-iframe-csp",
      disclosure: COST_DISCLOSURE,
    },
    models: ARENA_MODEL_CATALOG,
    leaderboard: computeArenaLeaderboard(all),
    matches: publicMatches,
    myPrivateMatches,
    showcaseMatch: buildShowcaseMatch(),
  };
}

export async function runArenaDuel(
  input: {
    userId: string;
    mode: ArenaMode;
    prompt: string;
    fighterA: ArenaFighterInput;
    fighterB: ArenaFighterInput;
    publishPublic?: boolean;
  },
  opts: { store?: ArenaStore; caller?: ArenaProviderCaller; now?: () => Date } = {},
): Promise<{ ok: true; match: Omit<ArenaMatchRecord, "ownerUserId"> } | { ok: false; code: "invalid" | "policy" | "quota"; detail: string }> {
  const prompt = (input.prompt ?? "").trim();
  if (prompt.length < 10 || prompt.length > MAX_PROMPT_CHARS) {
    return { ok: false, code: "invalid", detail: `Prompt must be between 10 and ${MAX_PROMPT_CHARS} characters.` };
  }
  const policy = taskPolicy(prompt);
  if (!policy.ok) return { ok: false, code: "policy", detail: policy.reason };

  const specA = findArenaModel(input.fighterA.provider, input.fighterA.modelId);
  const specB = findArenaModel(input.fighterB.provider, input.fighterB.modelId);
  if (!specA || !specB) {
    return { ok: false, code: "invalid", detail: "Unknown or unpriced fighter model rejected fail-closed. Pick models from the verified catalog." };
  }
  if (specA.requiresKey && !(input.fighterA.apiKey ?? "").trim()) {
    return { ok: false, code: "invalid", detail: `Fighter A (${specA.label}) requires your ephemeral BYOP API key.` };
  }
  if (specB.requiresKey && !(input.fighterB.apiKey ?? "").trim()) {
    return { ok: false, code: "invalid", detail: `Fighter B (${specB.label}) requires your ephemeral BYOP API key.` };
  }

  const store = opts.store ?? (await defaultArenaStore());
  const now = (opts.now ?? (() => new Date()))();
  const utcDay = now.toISOString().slice(0, 10);
  const usesShelterFree = !specA.requiresKey || !specB.requiresKey;
  if (usesShelterFree) {
    // Claimed before any model call, so concurrent duels can't all pass a count of finished matches.
    const claimed = await store.claimFreeDuelSlot(input.userId, utcDay, MAX_FREE_RUNS_PER_USER_PER_DAY);
    if (!claimed) {
      return {
        ok: false,
        code: "quota",
        detail: `Daily Shelter-free arena limit reached (${MAX_FREE_RUNS_PER_USER_PER_DAY}/day). Switch both fighters to BYOP keys or try again tomorrow.`,
      };
    }
  }

  const system =
    input.mode === "micro-game"
      ? "Output ONLY one raw, complete, self-contained HTML5 canvas mini-game document starting immediately with <!DOCTYPE html> and ending with </html>. No prose, no planning checklist, no explanation, and no markdown fences. Keep it compact (<=12KB) with inline CSS and inline JS, keyboard/pointer controls, live score counter, and instant restart. Zero external resources, zero network APIs, zero browser storage, and stay strictly inside the current window."
      : input.mode === "code-duel"
        ? "Return a concise, production-grade code solution with edge cases and a quick verification test. No filler."
        : "Return a crisp, high-signal, actionable answer with concrete steps and tradeoffs. No filler.";

  const caller = opts.caller ?? defaultArenaCaller;

  async function runSlot(slot: "A" | "B", spec: ArenaModelSpec, apiKey?: string): Promise<ArenaFighterOutput> {
    const started = Date.now();
    const res = await caller({
      spec,
      apiKey: spec.requiresKey ? (apiKey ?? "").trim() : null,
      system,
      prompt,
      maxOutputTokens: spec.maxOutputTokens,
      timeoutMs: PROVIDER_TIMEOUT_MS,
      beforeAttempt: !spec.requiresKey
        ? (modelId: string) => store.reserveArenaUnits(utcDay, arenaUnitsFor(modelId))
        : undefined,
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        slot,
        fighterKey: `${spec.provider}:${spec.modelId}`,
        provider: spec.provider,
        modelId: spec.modelId,
        label: spec.label,
        ok: false,
        output: "",
        sandboxHtml: null,
        sandboxSafe: false,
        sandboxReason: null,
        rubricScore: 0,
        latencyMs,
        worstCaseUsdEstimate: spec.worstCaseUsdPerTurn,
        error: res.error,
      };
    }
    let sandboxHtml: string | null = null;
    let sandboxSafe = false;
    let sandboxReason: string | null = null;
    let storedOutput = res.text.slice(0, MAX_GAME_HTML_BYTES);
    if (input.mode === "micro-game") {
      const checked = sanitizeArenaMicroGameHtml(res.text);
      if (checked.ok) {
        sandboxHtml = checked.html;
        sandboxSafe = true;
        storedOutput = checked.extracted;
      } else {
        sandboxReason = checked.reason;
      }
    }
    const rubricScore = scoreArenaOutput(input.mode, storedOutput, sandboxSafe);
    return {
      slot,
      fighterKey: `${spec.provider}:${res.modelUsed}`,
      provider: spec.provider,
      modelId: res.modelUsed,
      label: spec.label,
      ok: true,
      output: storedOutput,
      sandboxHtml,
      sandboxSafe,
      sandboxReason,
      rubricScore,
      latencyMs,
      worstCaseUsdEstimate: spec.worstCaseUsdPerTurn,
      error: null,
    };
  }

  const [fighterA, fighterB] = await Promise.all([
    runSlot("A", specA, input.fighterA.apiKey),
    runSlot("B", specB, input.fighterB.apiKey),
  ]);

  const autoWinner: "A" | "B" | "draw" =
    fighterA.rubricScore === fighterB.rubricScore
      ? "draw"
      : fighterA.rubricScore > fighterB.rubricScore
        ? "A"
        : "B";

  const id = createHash("sha256")
    .update(`${input.userId}:${now.toISOString()}:${prompt.slice(0, 80)}`)
    .digest("hex")
    .slice(0, 14);

  const match: ArenaMatchRecord = {
    id,
    createdAt: now.toISOString(),
    ownerUserId: input.userId,
    mode: input.mode,
    prompt,
    published: Boolean(input.publishPublic),
    fighterA,
    fighterB,
    autoWinner,
    votesA: 0,
    votesB: 0,
    costDisclosure: COST_DISCLOSURE,
  };
  await store.saveMatch(match);
  return { ok: true, match: stripOwner(match) };
}

export async function voteArenaMatch(
  input: { matchId: string; userId: string; choice: "A" | "B" },
  opts: { store?: ArenaStore } = {},
): Promise<{ ok: true; votesA: number; votesB: number } | { ok: false; detail: string }> {
  if (input.choice !== "A" && input.choice !== "B") return { ok: false, detail: "Vote must be A or B." };
  const store = opts.store ?? (await defaultArenaStore());
  const all = await store.listMatches(200);
  const match = all.find((m) => m.id === input.matchId);
  if (!match || !match.published) return { ok: false, detail: "Only published Arena matches can receive votes." };
  const saved = await store.saveVote(input.matchId, input.userId, input.choice);
  if (!saved.ok) return { ok: false, detail: "You already voted on this match." };
  const votes = await store.listVotes(input.matchId);
  const votesA = votes.filter((v) => v.choice === "A").length;
  const votesB = votes.filter((v) => v.choice === "B").length;
  await store.saveMatch({ ...match, votesA, votesB });
  return { ok: true, votesA, votesB };
}

export async function setArenaMatchPublished(
  input: { matchId: string; userId: string; published: boolean },
  opts: { store?: ArenaStore } = {},
): Promise<{ ok: true; published: boolean } | { ok: false; detail: string }> {
  const store = opts.store ?? (await defaultArenaStore());
  const updated = await store.updateMatchPublished(input.matchId, input.userId, input.published);
  if (!updated) return { ok: false, detail: "Match not found or you do not own it." };
  return { ok: true, published: updated.published };
}
