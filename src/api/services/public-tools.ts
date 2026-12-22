import { parseAllowlist, parseSpec } from "@/api/services/runtime";

/** Tool names and descriptions visible to a buyer, limited to the resident's allowlist. */
export function publicTools(specJson: string, allowlistJson: string): { name: string; description: string }[] {
  const allow = parseAllowlist(allowlistJson);
  const spec = parseSpec(specJson);
  const described = spec?.kind === "mcp" || spec?.kind === "package" || spec?.kind === "agent" ? spec.tools : [];
  return allow.map((name) => ({ name, description: described.find((tool) => tool.name === name)?.description ?? "" }));
}
