import { normalizeResidentSearch } from "./resident-search";
import type { industries } from "./industries";

export type Guide = (typeof industries)[number];
const synonyms: Record<string, string> = {
  jutiklio: "sensor", korpusas: "housing", korpuso: "housing",
  tilps: "fit", casing: "housing", sensors: "sensor", covers: "cover",
  budget: "cost", costs: "cost", costing: "cost", pricing: "cost",
  gaps: "clearance", gap: "clearance", blende: "bezel", servomotor: "servo",
  stowage: "storage", organiser: "organizer", clips: "clip"
};
const skip = new Set("the and for with from that this what how should can will my our into need want help make design have about please could would".split(" "));
function terms(text: string) {
  return new Set(normalizeResidentSearch(text).split(" ")
    .filter(t => t.length > 2 && !skip.has(t) && /\p{L}/u.test(t))
    .map(t => Object.hasOwn(synonyms, t) ? synonyms[t] : t));
}

// Generic request verbs alone do not identify a capability.
const requestWords = new Set("find summarize compare check review plan draft give explain estimate list identify measure describe suggest show calculate".split(" "));

export function matchBrief(guide: Guide, brief: string) {
  const query = terms(brief.slice(0, 1200));
  const seen = new Set<string>();
  const docs = guide.examples.map(item => ({
    item, title: terms(item.title), body: terms(item.prompt + " " + item.output)
  }));
  const counts = new Map<string, number>();
  for (const { title, body } of docs) {
    for (const term of new Set([...title, ...body])) counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return docs.map(({ item, title, body }) => {
    const hits = [...query].filter(t => title.has(t) || body.has(t));
    if (hits.every(t => requestWords.has(t))) return { item, score: 0 };
    const score = hits.reduce((n, t) => n + (title.has(t) ? 2 : 1) / (counts.get(t) ?? 1), 0);
    return { item, score };
  }).sort((a, b) => b.score - a.score).filter(({ item, score }) => {
    if (!score || !item.path.startsWith("/r/") || seen.has(item.path)) return false;
    seen.add(item.path);
    return true;
  }).slice(0, 3);
}

export function handoff(guide: Guide, brief: string) {
  return [
    guide.title, brief.trim(), "",
    "SketchMonkey — Explore two visual directions. Preserve the supplied dimensions and identify missing references.",
    guide.brief, "",
    "Review — Select one concept and attach the approved views. Confirm dimensions, material and mating surfaces before CAD.",
    "",
    "3D DJ — Use the approved concept to plan an editable CAD model. Flag unknown dimensions and propose a fit test. Wait for engineering review before fabrication."
  ].join("\n");
}
