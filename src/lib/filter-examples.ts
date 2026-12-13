type Example = { group: string; title: string; prompt: string; output: string; tool: string };

function words(value: string): string[] {
  return value.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
}

// Keep this filter local. No user text leaves the page.
export function filterExamples<T extends Example>(items: readonly T[], query: string, group: string) {
  const terms = [...new Set(words(query))];
  return items.filter(item => {
    if (group && item.group !== group) return false;
    if (!terms.length) return !query.trim();
    const tokens = words([item.group, item.title, item.prompt, item.output, item.tool].join(" "));
    return terms.every(term => tokens.some(token =>
      /\p{N}/u.test(term) ? token === term : token.startsWith(term)
    ));
  });
}
