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

export function matchBrief(guide: Guide, brief: string) {
  const query = terms(brief.slice(0, 1200));
  const seen = new Set<string>();
  return guide.examples.map(item => {
    const title = terms(item.title);
    const body = terms(item.prompt + " " + item.output);
    const hits = [...query].filter(t => title.has(t) || body.has(t));
    return { item, score: hits.reduce((n, t) => n + (title.has(t) ? 3 : 1), 0) };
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
