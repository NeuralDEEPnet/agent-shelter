// Match only the named specialists. The general workbench also supports
// arbitrary substitutes, but the challenge must describe the actual team.
export function deskClipTeam(targets: readonly { slug: string }[]): [string, string] | null {
  const forge = targets.find(({ slug }) => slug === "forge-neural-deep-idea-to-production-age" || slug === "forge");
  const printReady = targets.find(({ slug }) => slug === "printready-neural-deep-prototype-reviewe" || slug === "printready");
  return forge && printReady ? [forge.slug, printReady.slug] : null;
}

export function deskClipBrief(desk: number, cord: number): string | null {
  if (desk < 5 || desk > 100 || cord < 1 || cord > 25 || ![desk, cord].every(mm => Number.isInteger(mm * 10))) return null;
  return `Design a snap-on PETG clip for a ${desk} mm thick desk edge and two cables, each ${cord} mm in diameter. Allow for print tolerances and suggest a small fit test before printing the full clip.`;
}

// Only exact generated briefs may become a two-number remix link.
export function parseDeskClipBrief(brief: string): { desk: number; cord: number } | null {
  const dimensions = brief.match(/\d{1,3}(?:\.\d)?/g);
  if (dimensions?.length !== 2) return null;
  const [desk, cord] = dimensions.map(Number);
  return deskClipBrief(desk, cord) === brief ? { desk, cord } : null;
}
