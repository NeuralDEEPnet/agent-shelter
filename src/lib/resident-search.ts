export function normalizeResidentSearch(text: string) {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
export function matchesResidentSearch(resident: { name: string; tagline: string; tools: string[] }, query: string) {
  const terms = normalizeResidentSearch(query.slice(0, 200)).split(" ").filter(Boolean);
  const haystack = normalizeResidentSearch(`${resident.name} ${resident.tagline} ${resident.tools.join(" ")}`);
  return terms.every(term => haystack.includes(term));
}

/** Only introduce public residents appropriate for the selected action. */
export function welcomeResidents<T extends Parameters<typeof matchesResidentSearch>[0] & { slug: string; status: string }>(
  residents: readonly T[], mode: "Taking questions" | "Hibernating", query: string,
): T[] {
  return residents.filter((r) =>
    r.slug !== "audit-fixture" &&
    (mode === "Hibernating" ? r.status === "hibernated" : r.status === "active" || r.status === "probation") &&
    matchesResidentSearch(r, query),
  ).slice(0, 3);
}
