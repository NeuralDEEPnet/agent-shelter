import { industries } from "./industries";

type Example = (typeof industries)[number]["examples"][number];

function exampleId(item: Example) {
  return (item.group + "-" + item.title).toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

export function guideQuestionLink(item: Example) {
  return item.path + "?example=" + exampleId(item) + "#ask";
}

function lookup(slug: string, id: unknown) {
  if (typeof id !== "string" || !id || id.length > 160) return;
  for (const guide of industries) {
    const item = guide.examples.find(e => e.path === "/r/" + slug && exampleId(e) === id);
    if (item) return { guide, item };
  }
}

export function guideQuestion(slug: string, search: string) {
  const ids = new URLSearchParams(search).getAll("example");
  return ids.length === 1 ? lookup(slug, ids[0])?.item.prompt ?? "" : "";
}

// Source is a client hint. Store only fixed categories, never submitted text or caller IDs.
export function guideOutcome(slug: string, id: unknown, question: string, answered: boolean) {
  const match = lookup(slug, id);
  if (!match) return;
  const kind = match.item.prompt.trim() === question.trim() ? "sample" : "edited";
  return match.guide.slug + ":" + kind + ":" + (answered ? "ok" : "failed");
}

export function guideTotals(steps: { event: string; door: string; outcome: string; count: number }[]) {
  return industries.map(guide => {
    let submitted = 0, answered = 0, edited = 0;
    for (const step of steps) {
      if (step.event !== "guide_ask" || step.door !== "web") continue;
      const parts = step.outcome.split(":");
      const [slug, kind, result] = parts;
      if (parts.length !== 3 || slug !== guide.slug || !["edited", "sample"].includes(kind) || !["ok", "failed"].includes(result)) continue;
      submitted += step.count;
      if (result === "ok") answered += step.count;
      if (kind === "edited") edited += step.count;
    }
    return { guide: guide.group, submitted, answered, edited };
  });
}
