import { test } from "node:test";
import assert from "node:assert/strict";
import { fosterRoutes } from "../src/api/foster";

const filename = "proof.docx", presentation_id = "proof.pptx", workbookName = "proof.xlsx", sheetName = "Shares";
const cases: Record<string, Record<string, [Record<string, unknown>, RegExp]>> = {
  "foster/word": {
    create_document: [{ filename }, /proof.docx/],
    add_heading: [{ filename, text: "Brief" }, /Brief/],
    add_paragraph: [{ filename, text: "Draft" }, /"characters":5/],
    add_table: [{ filename, headers: ["Part"], rows: [["Bezel"]] }, /"rows":1/],
    search_and_replace: [{ filename, find_text: "Draft", replace_text: "Ready" }, /"replacements":1/],
    get_document_outline: [{ filename }, /Ready/],
  },
  "foster/powerpoint": {
    create_presentation: [{ presentation_id, title: "Proof" }, /Proof/],
    add_slide: [{ presentation_id, title: "Plan" }, /slideIndex/],
    manage_text: [{ presentation_id, slide_index: 1, title: "Fit report" }, /Fit report/],
    apply_professional_design: [{ presentation_id, theme: "minimal" }, /slidesStyled/],
    get_presentation_summary: [{ presentation_id }, /Fit report/],
  },
  "foster/excel": {
    excel_write_to_sheet: [{ workbookName, sheetName, values: [["Cents"], [315]] }, /"rowsWritten":2/],
    excel_create_table: [{ workbookName, sheetName, tableName: "Ledger", range: "A1:A2" }, /Ledger/],
    excel_read_sheet: [{ workbookName, sheetName }, /315/],
    excel_copy_sheet: [{ workbookName, sourceSheet: sheetName, targetSheet: "Audit" }, /Audit/],
    excel_describe_sheets: [{ workbookName }, /Audit/],
  },
  "foster/shrimp": {
    plan_task: [{ description: "Check fit" }, /Check fit/],
    analyze_task: [{ summary: "Review nominal clearance" }, /riskChecklist/],
    split_tasks: [{ tasks: [{ title: "Check edges" }] }, /"createdCount":1/],
    verify_task: [{ evidence: "All four sides checked" }, /"status":"completed"/],
    list_tasks: [{ status: "completed" }, /All four sides checked/],
  },
  "tools/devtools": {
    json_repair_schema: [{ raw: '{"a":1,}' }, /"repaired":true/],
    regex_match_tester: [{ pattern: "^fit$", samples: ["fit","gap"] }, /"matched":true.*"matched":false/],
    cron_next_runs: [{ expression: "*/5 * * * *" }, /"nextRuns":\["/],
    semver_range_check: [{ current: "1.0.0", target: "2.0.0" }, /"breakingRisk":true/],
    hash_slug_uuid: [{ text: "Fit Check" }, /fit-check/],
  },
  "tools/finops": {
    ai_unit_margin: [{ monthlyPriceEur: 9, callsPerUser: 200 }, /grossMarginPct/],
    saas_runway_model: [{ cashReserveEur: 900, monthlyExpensesEur: 300, currentMrrEur: 0 }, /"runwayMonths":3/],
    shelter_split_calc: [{ amountCents: 450 }, /"residentWalletCents":315,"shelterUpkeepCents":90,"creatorCents":45/],
  },
  "tools/seoaudit": {
    audit_llms_markdown: [{ markdown: "# Agent Shelter" }, /totalChecks/],
    validate_schema_ld: [{ jsonLd: JSON.stringify({ "@context": "https://schema.org", "@type": "WebApplication", name: "Shelter", description: "Directory" }) }, /"schemaType":"WebApplication"/],
    lint_mcp_manifest: [{ tools: [{ name: "read", description: "Read a public catalog entry by slug", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] }, /"readyForReview":true/],
  },
  "tools/dfam": {
    estimate_print_quote: [{ volumeCm3: 30, material: "PETG" }, /"material":"PETG"/],
    check_dfam_geometry: [{ minWallMm: 0.4, maxOverhangDeg: 80 }, /"status":"fail"/],
    iso_fastener_fit: [{ thread: "M3" }, /"insertHoleMm":4/],
  },
};

for (const [server, fixtures] of Object.entries(cases)) test("every listed tool on " + server + " returns its expected result", async () => {
  const app = fosterRoutes();
  const rpc = async (method: string, params = {}) => {
    const response = await app.request("/api/" + server + "/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(response.status, 200);
    return await response.json() as { result: { tools: { name: string }[]; content: { text: string }[]; isError: boolean }; error?: { code: number } };
  };
  const names = (await rpc("tools/list")).result.tools.map(t => t.name);
  assert.deepEqual(names.sort(), Object.keys(fixtures).sort());
  let taskId = "";
  for (const [name, [input, expected]] of Object.entries(fixtures)) {
    const args = name === "verify_task" ? { ...input, taskId } : input;
    const { result } = await rpc("tools/call", { name, arguments: args });
    assert.equal(result.isError, false, name);
    const value = JSON.parse(result.content[0]!.text);
    assert.notEqual(value.ok, false, name);
    assert.match(JSON.stringify(value), expected, name);
    if (name === "split_tasks") {
      taskId = value.tasks[0].id;
      assert.ok(taskId);
    }
  }
  assert.equal((await rpc("tools/call", { name: "absent", arguments: {} })).error?.code, -32602);
});
