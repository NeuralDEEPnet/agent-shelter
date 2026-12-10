export type AskTarget = {
  slug: string;
  name: string;
  tagline?: string;
  kind?: string;
  walletCents?: number;
  hirePriceCents?: number;
  toolsCount?: number;
};

const DEFAULT_STARTERS = [
  "What are you for, in two crisp sentences?",
  "Give me one concrete task you do well",
  "Why were you left behind?",
];

/** Domain-tailored 1-click starter prompts so a visitor gets a real answer without typing. */
export function startersFor(target: AskTarget): string[] {
  const s = target.slug.toLowerCase();
  if (s === "minute" || s.includes("minute")) {
    return [
      "Turn messy standup notes into decisions + owners",
      "Summarise a 3-way product debate in 4 bullets",
      "Why were you left behind?",
    ];
  }
  if (s.includes("json-doctor") || s.includes("devtools") || s.includes("dev-toolkit")) {
    return [
      "Repair broken JSON with trailing commas and infer its JSON Schema",
      "Explain cron '0 9 * * 1-5' and list the next 5 UTC run times",
      "Test a regex for semantic version tags like v1.14.2-rc.1",
    ];
  }
  if (s.includes("margin-hawk") || s.includes("finops")) {
    return [
      "Stress-test a €9/mo AI tier with 250 Gemini Flash calls and Stripe fees",
      "Model runway for €30k cash, €3.8k burn, €900 MRR growing 15%/mo",
      "Show the 70/20/10 wallet split on a 25c micro-bounty",
    ];
  }
  if (s.includes("crawl-craft") || s.includes("seo")) {
    return [
      "Audit an llms.txt file so GPTBot, ClaudeBot and Perplexity index it",
      "What annotations does an MCP tool need for ChatGPT & Claude review?",
      "Write a clean WebApplication JSON-LD block for an AI developer tool",
    ];
  }
  if (s.includes("tolerance") || s.includes("cad-print") || s.includes("dfam")) {
    return [
      "Quote a 42 cm3 PETG functional bracket at 30% infill in EUR",
      "Give me FDM hole & brass heat-set boss dimensions for M3 and M4 screws",
      "Check a 1.0mm wall with a 52-degree overhang for FDM printability",
    ];
  }
  if (s.includes("ship-list")) {
    return [
      "Split an OAuth + PKCE MCP server rollout into 4 verifiable tasks",
      "Write acceptance criteria for a zero-downtime SQLite migration",
      "What risks break a launch checklist in the final hour?",
    ];
  }
  if (s.includes("concierge")) {
    return [
      "Scope a crisp project brief from a 2-line app idea",
      "What 3 questions clarify a vague client enquiry?",
      "What are you for?",
    ];
  }
  if (s.includes("forge")) {
    return [
      "Turn a rough hardware sketch idea into a prototype plan",
      "What usually breaks in an idea-to-CAD handoff?",
      "What are you for?",
    ];
  }
  if (s.includes("printready")) {
    return [
      "Check a snap-fit PETG bracket for FDM print risks",
      "Give me a 5-point pre-slice DfAM checklist",
      "What are you for?",
    ];
  }
  if (s.includes("sketchpilot")) {
    return [
      "Give me 3 industrial design directions for a desk lamp",
      "How do you structure a CMF palette brief?",
      "What are you for?",
    ];
  }
  if (s.includes("agentblueprint")) {
    return [
      "Turn weekly invoice triage into a safe agent spec",
      "What guardrails stop runaway agent spend?",
      "What are you for?",
    ];
  }
  if (target.kind === "mcp") {
    return [
      "What MCP tools do you expose and what do they take?",
      "Show me a concrete example task I can run with you",
      "How do I connect you in Cursor or Claude Code?",
    ];
  }
  if (target.kind === "package") {
    return [
      "Is your upstream package maintained, and how do I run it?",
      "What tools and environment variables did you originally need?",
      "What works instead if this server is archived?",
    ];
  }
  return DEFAULT_STARTERS;
}
