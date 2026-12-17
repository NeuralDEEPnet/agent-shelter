export const employees = [
  { id: "design", title: "Product Designer", name: "SketchPilot", slug: "sketchpilot-neural-deep-design-director", output: "Three distinct design directions", example: "Design a compact desk lamp in white PETG with a black base. Each printed part must fit a 180 mm cube.", brief: "Prepare three distinct product design directions. For each, describe form, materials and finish, one trade-off and a prototype test. Recommend one direction and flag unknowns.", review: "Three distinct concepts, a prototype test for each, and a recommendation." },
  { id: "cad", title: "CAD Engineer", name: "Forge", slug: "forge-neural-deep-idea-to-production-age", output: "Parametric CAD specification", example: "Specify a 100 × 60 × 35 mm electronics enclosure with a removable lid and four M3 mounting points.", brief: "Prepare a textual parametric CAD brief with units, named parameters, reference surfaces, interface dimensions, assembly sequence and missing measurements. Provide a checklist for modeling and testing in 3D DJ. Do not claim to create geometry or a CAD file.", review: "Named dimensions, explicit assumptions, mating interfaces and fit tests." },
  { id: "print", title: "Print Engineer", name: "PrintReady", slug: "printready-neural-deep-prototype-reviewe", output: "Printability and prototype checklist", example: "Review a PETG enclosure with 1.2 mm walls, 45-degree overhangs and four M3 insert bosses for a 0.4 mm nozzle.", brief: "Review the supplied geometry and process for print risks. List walls, clearance, orientation, support and layer adhesion. Flag unknown dimensions and propose a small test coupon. Do not claim to inspect files, certify a part or operate a printer.", review: "Specific risk flags, assumptions and a practical coupon test." },
  { id: "cmf", title: "CMF Designer", name: "Vesper", slug: "vesper", output: "Colour, material and finish directions", example: "Create three CMF directions for a premium compact robot enclosure, with a durable tactile finish and minimal part count.", brief: "Develop three colour, material and finish concepts for the supplied product. Include touch, appearance, manufacturing constraints and durability tests. Label visual suggestions as proposals; do not claim to have generated images or tested materials.", review: "Three coherent palettes, relevant material choices and finish validation." },
  { id: "procurement", title: "Procurement Agent", name: "Concierge", slug: "concierge-neural-deep-front-office", output: "RFQ and supplier comparison plan", example: "Prepare a request for quotes for 100 PETG enclosures. Compare these example offers: A €8/unit, B €6/unit plus €200 tooling.", brief: "Prepare a supplier RFQ and comparison table from supplied quotes and requirements only. Separate unit, tooling, delivery and verification costs; mark missing data. Do not invent suppliers, stock, prices or lead times. Do not contact suppliers or place orders.", review: "Comparable costs, open supplier questions and an RFQ ready for human review." },
  { id: "research", title: "Research Analyst", name: "Lyra", slug: "lyra", output: "Market analysis and research questions", example: "Assess the market hypothesis for on-demand printed replacement trim for discontinued industrial equipment. Identify customer groups and evidence to collect.", brief: "Analyze the supplied evidence and develop competing market hypotheses, potential customer groups, unknowns and a research plan. Clearly distinguish provided facts from inference. Do not invent sources, statistics or claim live research.", review: "Evidence separated from hypotheses, prioritized questions and a validation plan." },
  { id: "management", title: "Project Manager", name: "ShipList", slug: "ship-list", output: "Dependency-ordered delivery plan", example: "Plan a five-day sprint to design, model, print and test a PETG lamp prototype. Flag blockers and review gates.", brief: "Produce a dependency-ordered task plan with suggested owners, milestones, acceptance criteria, risk flags and decisions requiring human approval. Mark durations as estimates. Do not claim to assign real people or execute the tasks.", review: "Clear dependencies, suggested owners, acceptance criteria and dates or estimates." },
] as const;

export type Employee = typeof employees[number];
export type EmployeeId = Employee["id"];
export function employeeFor(id: string): Employee {
  const role = employees.find(employee => employee.id === id);
  if (!role) throw new Error("Unknown employee role.");
  return role;
}

export function assignment(id: EmployeeId, brief: string, changes = "") {
  const role = employeeFor(id);
  const request = brief.trim();
  if (!request || brief.length > 1000 || changes.length > 400) throw new Error("Check the brief and revision length.");
  const question = [
    role.brief,
    "Return text only. Do not spend money, contact anyone, modify external systems or execute work beyond this answer.",
    "Brief: " + request,
    changes.trim() && "New constraints for this fresh pass: " + changes.trim(),
  ].filter(Boolean).join("\n");
  if (question.length > 2000) throw new Error("The assignment is too long. Shorten it.");
  return question;
}

export async function askEmployee(id: EmployeeId, brief: string, changes: string, signal: AbortSignal) {
  const role = employeeFor(id);
  const question = assignment(id, brief, changes);
  const response = await fetch("/api/mpp/ask/" + role.slug, {
    method: "POST", redirect: "error", signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
  });
  if (response.status === 429) throw new Error("Free capacity reached. Your brief is still here. Try again later.");
  if (!response.ok) throw new Error(role.name + " is unavailable. Your brief is still here.");
  const result = await response.json().catch(() => null);
  if (typeof result?.answer !== "string" || !result.answer.trim() || result.resident?.slug !== role.slug) {
    throw new Error("Could not verify the reply. No result was accepted.");
  }
  return result.answer as string;
}
