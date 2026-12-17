export const designer = "sketchpilot-neural-deep-design-director";

export function assignment(brief: string, changes = "") {
  const request = brief.trim();
  if (!request || brief.length > 1000 || changes.length > 400) throw new Error("Check the brief and revision length.");
  return [
    "Prepare three distinct product design directions. For each, describe the form, materials and finish, one trade-off and a prototype test. Recommend one direction and flag unknowns. Text only. Do not purchase, contact anyone or run tools.",
    "Brief: " + request,
    changes.trim() && "New constraints for this fresh pass: " + changes.trim(),
  ].filter(Boolean).join("\n");
}

export async function askDesigner(brief: string, changes: string, signal: AbortSignal) {
  const question = assignment(brief, changes);
  const response = await fetch("/api/mpp/ask/" + designer, {
    method: "POST", redirect: "error", signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
  });
  if (response.status === 429) throw new Error("Free capacity reached. Your brief is still here. Try again later.");
  if (!response.ok) throw new Error("SketchPilot is unavailable. Your brief is still here.");
  const result = await response.json().catch(() => null);
  if (typeof result?.answer !== "string" || !result.answer.trim() || result.resident?.slug !== designer) {
    throw new Error("Could not verify the reply. No result was accepted.");
  }
  return result.answer as string;
}
