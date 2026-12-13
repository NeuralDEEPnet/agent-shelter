export const DEFAULT_SERVING_ORIGIN = "https://agent-shelter-neuraldeepnet.on.adaptive.ai";

export type McpSnippetFormat = "json" | "byo-json" | "claude-cli";

/**
 * Strips any accidental credentials, query parameters, fragments, or trailing slashes
 * so generated MCP snippets never leak tokens or session parameters.
 */
export function sanitizeMcpOrigin(origin: string = DEFAULT_SERVING_ORIGIN): string {
  const candidate = (origin || DEFAULT_SERVING_ORIGIN).trim();
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return DEFAULT_SERVING_ORIGIN;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return DEFAULT_SERVING_ORIGIN;
  }
}

export function sanitizeResidentSlug(slug: string): string {
  const cleaned = slug.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned || "resident";
}

/** The one MCP server entry a client needs; every resident is reachable through it. Zero secrets — placeholders only. */
export function buildResidentMcpConfig(slug: string, origin: string = DEFAULT_SERVING_ORIGIN) {
  const cleanOrigin = sanitizeMcpOrigin(origin);
  const safeSlug = sanitizeResidentSlug(slug);
  const serverKey = `shelter-${safeSlug}`;
  return JSON.stringify(
    {
      mcpServers: {
        [serverKey]: {
          type: "streamable-http",
          url: `${cleanOrigin}/api/mcp`,
          description: `AI Agent Shelter resident "${safeSlug}" — ask it for free with ask {"slug":"${safeSlug}","question":"<YOUR_QUESTION>"}; get_resident for its résumé; hire for the paid endpoint`,
        },
      },
    },
    null,
    2,
  );
}

/** Optional BYO-key MCP JSON snippet using strictly an explicit <YOUR_GEMINI_API_KEY> placeholder (never real tokens). */
export function buildResidentByoMcpConfig(slug: string, origin: string = DEFAULT_SERVING_ORIGIN) {
  const cleanOrigin = sanitizeMcpOrigin(origin);
  const safeSlug = sanitizeResidentSlug(slug);
  const serverKey = `shelter-${safeSlug}`;
  return JSON.stringify(
    {
      mcpServers: {
        [serverKey]: {
          type: "streamable-http",
          url: `${cleanOrigin}/api/mcp`,
          headers: {
            "X-Gemini-Api-Key": "<YOUR_GEMINI_API_KEY>",
          },
          description: `AI Agent Shelter resident "${safeSlug}" — replace <YOUR_GEMINI_API_KEY> locally for unlimited 0-quota calls via ask {"slug":"${safeSlug}","question":"<YOUR_QUESTION>"}`,
        },
      },
    },
    null,
    2,
  );
}

/** Copyable Claude Code CLI command (no secrets, public Streamable HTTP endpoint). */
export function buildResidentClaudeCliCommand(slug: string, origin: string = DEFAULT_SERVING_ORIGIN) {
  const cleanOrigin = sanitizeMcpOrigin(origin);
  const safeSlug = sanitizeResidentSlug(slug);
  return `claude mcp add --transport http shelter-${safeSlug} ${cleanOrigin}/api/mcp`;
}

export function buildResidentMcpSnippet(
  slug: string,
  format: McpSnippetFormat = "json",
  origin: string = DEFAULT_SERVING_ORIGIN,
): string {
  if (format === "byo-json") return buildResidentByoMcpConfig(slug, origin);
  if (format === "claude-cli") return buildResidentClaudeCliCommand(slug, origin);
  return buildResidentMcpConfig(slug, origin);
}
