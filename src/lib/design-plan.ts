import type { Guide } from "./brief-match";

export function euroCents(raw: string): number | null {
  const match = /^(0|[1-9]\d{0,6})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

export const euro = (cents: number) => "€" + (cents / 100).toFixed(2);

export function prepareDesign(guide: Guide, brief: string, selection: string, sketch: string, cad: string) {
  const a = euroCents(sketch);
  const b = euroCents(cad);
  const total = a === null || b === null ? null : a + b;
  const concept = [
    guide.title, brief.trim(), guide.brief,
    "Explore two visual directions. Preserve supplied dimensions and label missing references. Provide a front and side view for review."
  ].join("\n\n");
  const model = selection.trim() && brief.trim() ? [
    guide.title, brief.trim(), "Selected direction and dimensions", selection.trim(),
    "Use the attached approved views. Ask about missing dimensions before modeling. Prepare an editable CAD model and a fit-test plan. Require engineering review before fabrication."
  ].join("\n\n") : "";
  return { concept, model, total };
}

/**
 * Open 3DJ's CAD workspace with the prepared prompt already in its describe box.
 * 3DJ only fills the box; nothing is generated until the person presses its button.
 * 3DJ keeps at most 2,000 characters.
 */
export function threeDjPromptUrl(prompt: string): string {
  const text = Array.from(prompt.trim()).slice(0, 2000).join("");
  if (!text) return "https://www.3dj.app/workspace";
  return "https://www.3dj.app/workspace?" + new URLSearchParams({ prompt: text, from: "agent-shelter" }).toString();
}
