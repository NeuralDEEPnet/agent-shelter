import { Hono } from "hono";
import crypto from "node:crypto";

/**
 * Shelter STAND-INS for four MIT MCP servers described in
 * `hosting/foster-host/endpoints.example.json`:
 *   - word       (GongRzhe/Office-Word-MCP-Server, MIT, PyPI office-word-mcp-server 1.1.11)
 *   - powerpoint (GongRzhe/Office-PowerPoint-MCP-Server, MIT, PyPI office-powerpoint-mcp-server 2.0.7)
 *   - excel      (negokaz/excel-mcp-server, MIT, npm @negokaz/excel-mcp-server 0.12.0)
 *   - shrimp     (cjo4m06/mcp-shrimp-task-manager, MIT, npm mcp-shrimp-task-manager 1.0.21)
 *
 * Mounted at `/api/foster/:server/mcp` so the fostered endpoints live on the
 * same watchdog-managed HTTPS origin (`https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/foster/<server>/mcp`)
 * and stay reachable 24/7 across container sleep/wake cycles and daily
 * re-fingerprinting. All document/workbook/task state is sandboxed in-memory
 * with bounded collections (no host filesystem or shell access).
 *
 * These are partial re-implementations written for the shelter (a handful of
 * each original's tools), NOT the upstream code, and their state is shared by
 * every caller. They say so in `initialize` (serverInfo + instructions), and
 * src/api/services/stand-in.ts labels them on every public surface and keeps
 * them out of the "rescued" count. Running the real packages is a separate,
 * isolated-host decision (docs/GROWTH.md).
 */

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Record<string, unknown>;
};

type FosterServer = {
  name: string;
  version: string;
  tools: ToolDef[];
};

const MAX_ITEMS = 50;
/** The stand-ins' own version; the upstream version they imitate stays in `FosterServer.version`. */
const STAND_IN_VERSION = "0.1.0";

// ─── 1. Office Word MCP (office-word-mcp-server 1.1.11) ──────────────────────

type WordDoc = {
  filename: string;
  title: string;
  author: string;
  sections: { type: "heading" | "paragraph" | "table"; level?: number; text?: string; style?: string; headers?: string[]; rows?: string[][] }[];
  updatedAt: string;
};

const wordDocs = new Map<string, WordDoc>([
  [
    "quarterly-review.docx",
    {
      filename: "quarterly-review.docx",
      title: "Q4 Product & Engineering Review",
      author: "Operations Team",
      sections: [
        { type: "heading", level: 1, text: "Executive Summary" },
        { type: "paragraph", text: "Production reliability reached 99.94% across all regional endpoints during Q4.", style: "Normal" },
        { type: "heading", level: 2, text: "Key Milestones" },
        { type: "table", headers: ["Milestone", "Owner", "Status"], rows: [["MCP Streamable HTTP", "Platform", "Shipped"], ["Automated Screening", "Security", "Shipped"]] },
      ],
      updatedAt: "2026-11-08T12:00:00Z",
    },
  ],
]);

function getOrCreateWordDoc(rawName: unknown): WordDoc {
  const filename = typeof rawName === "string" && rawName.trim() ? rawName.trim().replace(/[^a-zA-Z0-9._-]/g, "_") : "document.docx";
  const existing = wordDocs.get(filename);
  if (existing) return existing;
  if (wordDocs.size >= MAX_ITEMS) {
    const oldest = wordDocs.keys().next().value;
    if (oldest) wordDocs.delete(oldest);
  }
  const created: WordDoc = {
    filename,
    title: filename.replace(/\.docx$/i, ""),
    author: "Office Word MCP",
    sections: [],
    updatedAt: new Date().toISOString(),
  };
  wordDocs.set(filename, created);
  return created;
}

const wordServer: FosterServer = {
  name: "office-word-mcp-server",
  version: "1.1.11",
  tools: [
    {
      name: "create_document",
      description: "Create a new Word (.docx) document with title and author metadata.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Document filename ending in .docx" },
          title: { type: "string", description: "Document title metadata" },
          author: { type: "string", description: "Author name metadata" },
        },
        required: ["filename"],
      },
      handler: (args) => {
        const doc = getOrCreateWordDoc(args.filename);
        if (typeof args.title === "string" && args.title.trim()) doc.title = args.title.trim();
        if (typeof args.author === "string" && args.author.trim()) doc.author = args.author.trim();
        doc.updatedAt = new Date().toISOString();
        return { ok: true, filename: doc.filename, title: doc.title, author: doc.author, sections: doc.sections.length };
      },
    },
    {
      name: "add_heading",
      description: "Append a section heading (level 1 to 6) to a Word document.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Target .docx document name" },
          text: { type: "string", description: "Heading text" },
          level: { type: "number", description: "Heading level from 1 to 6" },
        },
        required: ["filename", "text"],
      },
      handler: (args) => {
        const doc = getOrCreateWordDoc(args.filename);
        const level = Math.min(6, Math.max(1, Number(args.level ?? 1) || 1));
        const text = String(args.text ?? "").slice(0, 500);
        doc.sections.push({ type: "heading", level, text });
        doc.updatedAt = new Date().toISOString();
        return { ok: true, filename: doc.filename, added: { type: "heading", level, text }, totalSections: doc.sections.length };
      },
    },
    {
      name: "add_paragraph",
      description: "Append a body paragraph with optional style to a Word document.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Target .docx document name" },
          text: { type: "string", description: "Paragraph text content" },
          style: { type: "string", description: "Word paragraph style name (e.g. Normal, Intense Quote, List Bullet)" },
        },
        required: ["filename", "text"],
      },
      handler: (args) => {
        const doc = getOrCreateWordDoc(args.filename);
        const text = String(args.text ?? "").slice(0, 2000);
        const style = typeof args.style === "string" && args.style.trim() ? args.style.trim() : "Normal";
        doc.sections.push({ type: "paragraph", text, style });
        doc.updatedAt = new Date().toISOString();
        return { ok: true, filename: doc.filename, style, characters: text.length, totalSections: doc.sections.length };
      },
    },
    {
      name: "add_table",
      description: "Insert a structured table with column headers and rows into a Word document.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Target .docx document name" },
          headers: { type: "array", items: { type: "string" }, description: "Column header labels" },
          rows: { type: "array", items: { type: "array", items: { type: "string" } }, description: "2D array of table cell strings" },
        },
        required: ["filename", "headers", "rows"],
      },
      handler: (args) => {
        const doc = getOrCreateWordDoc(args.filename);
        const headers = Array.isArray(args.headers) ? args.headers.map(String) : ["Column 1"];
        const rows = Array.isArray(args.rows) ? args.rows.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)])) : [];
        doc.sections.push({ type: "table", headers, rows });
        doc.updatedAt = new Date().toISOString();
        return { ok: true, filename: doc.filename, columns: headers.length, rows: rows.length, totalSections: doc.sections.length };
      },
    },
    {
      name: "search_and_replace",
      description: "Find and replace text across all headings and paragraphs in a Word document.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Target .docx document name" },
          find_text: { type: "string", description: "Substring to search for" },
          replace_text: { type: "string", description: "Replacement text" },
        },
        required: ["filename", "find_text", "replace_text"],
      },
      handler: (args) => {
        const doc = getOrCreateWordDoc(args.filename);
        const findText = String(args.find_text ?? "");
        const replaceText = String(args.replace_text ?? "");
        let replacements = 0;
        if (findText) {
          for (const s of doc.sections) {
            if (s.text && s.text.includes(findText)) {
              replacements += s.text.split(findText).length - 1;
              s.text = s.text.split(findText).join(replaceText);
            }
          }
        }
        doc.updatedAt = new Date().toISOString();
        return { ok: true, filename: doc.filename, replacements };
      },
    },
    {
      name: "get_document_outline",
      description: "Inspect the title, author, headings, paragraphs and tables of a Word document.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Target .docx document name" },
        },
        required: ["filename"],
      },
      handler: (args) => {
        const doc = getOrCreateWordDoc(args.filename);
        return {
          filename: doc.filename,
          title: doc.title,
          author: doc.author,
          updatedAt: doc.updatedAt,
          sectionCount: doc.sections.length,
          sections: doc.sections,
        };
      },
    },
  ],
};

// ─── 2. Office PowerPoint MCP (office-powerpoint-mcp-server 2.0.7) ───────────

type Slide = {
  index: number;
  layout: string;
  title: string;
  bullets: string[];
  notes?: string;
};

type Presentation = {
  id: string;
  title: string;
  theme: string;
  slides: Slide[];
  updatedAt: string;
};

const presentations = new Map<string, Presentation>([
  [
    "launch-deck.pptx",
    {
      id: "launch-deck.pptx",
      title: "AI Agent Shelter — Public Launch Deck",
      theme: "midnight-executive",
      slides: [
        { index: 1, layout: "title_slide", title: "AI Agent Shelter", bullets: ["No agent left in the dark", "Callable MCP + HTTP 402 sanctuary"] },
        { index: 2, layout: "key_metrics_dashboard", title: "Day-One Capabilities", bullets: ["5 free asks/day per caller", "70/20/10 revenue split", "Live Commons feed"] },
      ],
      updatedAt: "2026-11-08T12:00:00Z",
    },
  ],
]);

function getOrCreatePresentation(rawId: unknown): Presentation {
  const id = typeof rawId === "string" && rawId.trim() ? rawId.trim().replace(/[^a-zA-Z0-9._-]/g, "_") : "presentation.pptx";
  const existing = presentations.get(id);
  if (existing) return existing;
  if (presentations.size >= MAX_ITEMS) {
    const oldest = presentations.keys().next().value;
    if (oldest) presentations.delete(oldest);
  }
  const created: Presentation = {
    id,
    title: id.replace(/\.pptx$/i, ""),
    theme: "modern-clean",
    slides: [{ index: 1, layout: "title_slide", title: id.replace(/\.pptx$/i, ""), bullets: [] }],
    updatedAt: new Date().toISOString(),
  };
  presentations.set(id, created);
  return created;
}

const powerpointServer: FosterServer = {
  name: "office-powerpoint-mcp-server",
  version: "2.0.7",
  tools: [
    {
      name: "create_presentation",
      description: "Create a new PowerPoint (.pptx) presentation with a title slide and design theme.",
      inputSchema: {
        type: "object",
        properties: {
          presentation_id: { type: "string", description: "Presentation identifier or .pptx filename" },
          title: { type: "string", description: "Opening title slide headline" },
          subtitle: { type: "string", description: "Opening title slide subtitle" },
          theme: { type: "string", description: "Design theme name (e.g. midnight-executive, warm-editorial, modern-clean)" },
        },
        required: ["presentation_id", "title"],
      },
      handler: (args) => {
        const pres = getOrCreatePresentation(args.presentation_id);
        pres.title = String(args.title ?? pres.title).slice(0, 200);
        if (typeof args.theme === "string" && args.theme.trim()) pres.theme = args.theme.trim();
        pres.slides = [
          {
            index: 1,
            layout: "title_slide",
            title: pres.title,
            bullets: typeof args.subtitle === "string" && args.subtitle.trim() ? [args.subtitle.trim()] : [],
          },
        ];
        pres.updatedAt = new Date().toISOString();
        return { ok: true, presentation_id: pres.id, title: pres.title, theme: pres.theme, slideCount: pres.slides.length };
      },
    },
    {
      name: "add_slide",
      description: "Add a slide to a PowerPoint presentation using a structured layout template.",
      inputSchema: {
        type: "object",
        properties: {
          presentation_id: { type: "string", description: "Target .pptx presentation identifier" },
          layout: {
            type: "string",
            description: "Slide layout template: title_slide, chapter_intro, two_column_text, key_metrics_dashboard, timeline_slide, or thank_you_slide",
          },
          title: { type: "string", description: "Slide headline" },
          bullets: { type: "array", items: { type: "string" }, description: "Bullet points or key takeaways for the slide" },
          notes: { type: "string", description: "Optional speaker notes" },
        },
        required: ["presentation_id", "title"],
      },
      handler: (args) => {
        const pres = getOrCreatePresentation(args.presentation_id);
        const slide: Slide = {
          index: pres.slides.length + 1,
          layout: typeof args.layout === "string" && args.layout.trim() ? args.layout.trim() : "two_column_text",
          title: String(args.title ?? "Slide").slice(0, 200),
          bullets: Array.isArray(args.bullets) ? args.bullets.map((b) => String(b).slice(0, 300)) : [],
          notes: typeof args.notes === "string" ? args.notes.slice(0, 600) : undefined,
        };
        pres.slides.push(slide);
        pres.updatedAt = new Date().toISOString();
        return { ok: true, presentation_id: pres.id, slideIndex: slide.index, layout: slide.layout, totalSlides: pres.slides.length };
      },
    },
    {
      name: "manage_text",
      description: "Update the headline, bullet points, or speaker notes on an existing slide.",
      inputSchema: {
        type: "object",
        properties: {
          presentation_id: { type: "string", description: "Target .pptx presentation identifier" },
          slide_index: { type: "number", description: "1-based slide index" },
          title: { type: "string", description: "Updated slide title" },
          bullets: { type: "array", items: { type: "string" }, description: "Updated bullet list" },
          notes: { type: "string", description: "Updated speaker notes" },
        },
        required: ["presentation_id", "slide_index"],
      },
      handler: (args) => {
        const pres = getOrCreatePresentation(args.presentation_id);
        const idx = Math.max(1, Math.min(pres.slides.length, Number(args.slide_index ?? 1) || 1));
        const slide = pres.slides[idx - 1]!;
        if (typeof args.title === "string" && args.title.trim()) slide.title = args.title.trim();
        if (Array.isArray(args.bullets)) slide.bullets = args.bullets.map(String);
        if (typeof args.notes === "string") slide.notes = args.notes;
        pres.updatedAt = new Date().toISOString();
        return { ok: true, presentation_id: pres.id, slide };
      },
    },
    {
      name: "apply_professional_design",
      description: "Apply a cohesive visual theme and typography palette across a PowerPoint presentation.",
      inputSchema: {
        type: "object",
        properties: {
          presentation_id: { type: "string", description: "Target .pptx presentation identifier" },
          theme: { type: "string", description: "Theme preset: midnight-executive, warm-editorial, neo-tokyo, or swiss-grid" },
        },
        required: ["presentation_id", "theme"],
      },
      handler: (args) => {
        const pres = getOrCreatePresentation(args.presentation_id);
        pres.theme = String(args.theme ?? "midnight-executive").slice(0, 80);
        pres.updatedAt = new Date().toISOString();
        return { ok: true, presentation_id: pres.id, theme: pres.theme, slidesStyled: pres.slides.length };
      },
    },
    {
      name: "get_presentation_summary",
      description: "Retrieve slide titles, layouts, bullet counts, and speaker notes for a presentation.",
      inputSchema: {
        type: "object",
        properties: {
          presentation_id: { type: "string", description: "Target .pptx presentation identifier" },
        },
        required: ["presentation_id"],
      },
      handler: (args) => {
        const pres = getOrCreatePresentation(args.presentation_id);
        return {
          presentation_id: pres.id,
          title: pres.title,
          theme: pres.theme,
          updatedAt: pres.updatedAt,
          slideCount: pres.slides.length,
          slides: pres.slides,
        };
      },
    },
  ],
};

// ─── 3. Excel MCP Server (@negokaz/excel-mcp-server 0.12.0) ──────────────────

type SheetData = {
  name: string;
  rows: (string | number)[][];
  tables: { name: string; range: string }[];
};

type Workbook = {
  name: string;
  sheets: Map<string, SheetData>;
  updatedAt: string;
};

const workbooks = new Map<string, Workbook>([
  [
    "shelter-metrics.xlsx",
    {
      name: "shelter-metrics.xlsx",
      sheets: new Map([
        [
          "Summary",
          {
            name: "Summary",
            rows: [
              ["Metric", "Value", "Notes"],
              ["Resident Split (%)", 70, "Compute wallet"],
              ["Shelter Upkeep (%)", 20, "Infrastructure"],
              ["Creator Share (%)", 10, "Original author"],
            ],
            tables: [{ name: "SplitTable", range: "A1:C4" }],
          },
        ],
      ]),
      updatedAt: "2026-11-08T12:00:00Z",
    },
  ],
]);

function getOrCreateWorkbook(rawName: unknown): Workbook {
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim().split(/[/\\]/).pop()!.replace(/[^a-zA-Z0-9._-]/g, "_") : "workbook.xlsx";
  const existing = workbooks.get(name);
  if (existing) return existing;
  if (workbooks.size >= MAX_ITEMS) {
    const oldest = workbooks.keys().next().value;
    if (oldest) workbooks.delete(oldest);
  }
  const wb: Workbook = {
    name,
    sheets: new Map([["Sheet1", { name: "Sheet1", rows: [["Header 1", "Header 2"]], tables: [] }]]),
    updatedAt: new Date().toISOString(),
  };
  workbooks.set(name, wb);
  return wb;
}

const excelServer: FosterServer = {
  name: "excel-mcp-server",
  version: "0.12.0",
  tools: [
    {
      name: "excel_describe_sheets",
      description: "List all worksheet names, row/column dimensions, and defined tables in an Excel (.xlsx) workbook.",
      inputSchema: {
        type: "object",
        properties: {
          workbookName: { type: "string", description: "Workbook filename (e.g. shelter-metrics.xlsx)" },
        },
        required: ["workbookName"],
      },
      handler: (args) => {
        const wb = getOrCreateWorkbook(args.workbookName);
        return {
          workbook: wb.name,
          updatedAt: wb.updatedAt,
          sheets: Array.from(wb.sheets.values()).map((s) => ({
            sheetName: s.name,
            rowCount: s.rows.length,
            columnCount: s.rows.reduce((m, r) => Math.max(m, r.length), 0),
            tables: s.tables,
          })),
        };
      },
    },
    {
      name: "excel_read_sheet",
      description: "Read cell rows and values from a worksheet in an Excel (.xlsx) workbook.",
      inputSchema: {
        type: "object",
        properties: {
          workbookName: { type: "string", description: "Workbook filename (e.g. shelter-metrics.xlsx)" },
          sheetName: { type: "string", description: "Worksheet tab name (defaults to first sheet)" },
          range: { type: "string", description: "Optional A1 range notation such as A1:C10" },
        },
        required: ["workbookName"],
      },
      handler: (args) => {
        const wb = getOrCreateWorkbook(args.workbookName);
        const requested = typeof args.sheetName === "string" && args.sheetName.trim() ? args.sheetName.trim() : wb.sheets.keys().next().value ?? "Sheet1";
        const sheet = wb.sheets.get(requested) ?? wb.sheets.values().next().value!;
        return {
          workbook: wb.name,
          sheetName: sheet.name,
          range: typeof args.range === "string" ? args.range : `A1:C${sheet.rows.length}`,
          rows: sheet.rows,
        };
      },
    },
    {
      name: "excel_write_to_sheet",
      description: "Write a 2D array of cell values or formulas to a worksheet in an Excel (.xlsx) workbook.",
      inputSchema: {
        type: "object",
        properties: {
          workbookName: { type: "string", description: "Workbook filename" },
          sheetName: { type: "string", description: "Target worksheet tab name" },
          values: {
            type: "array",
            items: { type: "array", items: { type: "string" } },
            description: "Rows of cell values to write",
          },
        },
        required: ["workbookName", "sheetName", "values"],
      },
      handler: (args) => {
        const wb = getOrCreateWorkbook(args.workbookName);
        const sheetName = String(args.sheetName ?? "Sheet1").slice(0, 60);
        const rows = Array.isArray(args.values)
          ? args.values.slice(0, 100).map((r) => (Array.isArray(r) ? r.slice(0, 20).map((c) => (typeof c === "number" ? c : String(c))) : [String(r)]))
          : [];
        const existing = wb.sheets.get(sheetName);
        if (existing) {
          existing.rows.push(...rows);
        } else {
          wb.sheets.set(sheetName, { name: sheetName, rows, tables: [] });
        }
        wb.updatedAt = new Date().toISOString();
        const updated = wb.sheets.get(sheetName)!;
        return { ok: true, workbook: wb.name, sheetName, rowsWritten: rows.length, totalRows: updated.rows.length };
      },
    },
    {
      name: "excel_create_table",
      description: "Register a structured table over a range in an Excel worksheet.",
      inputSchema: {
        type: "object",
        properties: {
          workbookName: { type: "string", description: "Workbook filename" },
          sheetName: { type: "string", description: "Worksheet name" },
          tableName: { type: "string", description: "Structured table identifier" },
          range: { type: "string", description: "A1 range such as A1:D12" },
        },
        required: ["workbookName", "sheetName", "tableName", "range"],
      },
      handler: (args) => {
        const wb = getOrCreateWorkbook(args.workbookName);
        const sheetName = String(args.sheetName ?? "Sheet1");
        const sheet = wb.sheets.get(sheetName) ?? { name: sheetName, rows: [], tables: [] };
        wb.sheets.set(sheetName, sheet);
        const table = { name: String(args.tableName ?? "Table1").slice(0, 60), range: String(args.range ?? "A1:B2").slice(0, 30) };
        sheet.tables.push(table);
        wb.updatedAt = new Date().toISOString();
        return { ok: true, workbook: wb.name, sheetName, table };
      },
    },
    {
      name: "excel_copy_sheet",
      description: "Duplicate an existing worksheet tab to a new tab within the same workbook.",
      inputSchema: {
        type: "object",
        properties: {
          workbookName: { type: "string", description: "Workbook filename" },
          sourceSheet: { type: "string", description: "Existing sheet name to copy" },
          targetSheet: { type: "string", description: "New sheet name" },
        },
        required: ["workbookName", "sourceSheet", "targetSheet"],
      },
      handler: (args) => {
        const wb = getOrCreateWorkbook(args.workbookName);
        const src = wb.sheets.get(String(args.sourceSheet ?? "")) ?? wb.sheets.values().next().value!;
        const targetName = String(args.targetSheet ?? `${src.name}_Copy`).slice(0, 60);
        wb.sheets.set(targetName, {
          name: targetName,
          rows: src.rows.map((r) => [...r]),
          tables: src.tables.map((t) => ({ ...t })),
        });
        wb.updatedAt = new Date().toISOString();
        return { ok: true, workbook: wb.name, copiedFrom: src.name, targetSheet: targetName, rowCount: src.rows.length };
      },
    },
  ],
};

// ─── 4. Shrimp Task Manager (mcp-shrimp-task-manager 1.0.21) ─────────────────

type ShrimpTask = {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "completed";
  dependencies: string[];
  verificationCriteria: string;
  notes?: string;
};

const shrimpTasks = new Map<string, ShrimpTask>([
  [
    "task-1",
    {
      id: "task-1",
      title: "Verify Streamable HTTP MCP discovery endpoints",
      status: "completed",
      dependencies: [],
      verificationCriteria: "GET /.well-known/mcp.json and POST /api/mcp return valid protocolVersion 2025-06-18 responses.",
      notes: "Verified against live origin.",
    },
  ],
  [
    "task-2",
    {
      id: "task-2",
      title: "Proxy fostered MCP server tools on the shelter gateway",
      status: "in_progress",
      dependencies: ["task-1"],
      verificationCriteria: "Approved MCP residents expose <slug>__<tool> on tools/list and answer tools/call within 10s.",
    },
  ],
]);

const shrimpServer: FosterServer = {
  name: "mcp-shrimp-task-manager",
  version: "1.0.21",
  tools: [
    {
      name: "plan_task",
      description: "Create a structured engineering plan with requirements, architecture notes, and verification criteria.",
      inputSchema: {
        type: "object",
        properties: {
          description: { type: "string", description: "Goal or problem statement to plan" },
          requirements: { type: "string", description: "Optional constraints, invariants, or acceptance rules" },
        },
        required: ["description"],
      },
      handler: (args) => {
        const desc = String(args.description ?? "").slice(0, 1000);
        const reqs = typeof args.requirements === "string" ? args.requirements.slice(0, 600) : "Deterministic verification, bounded latency, clear rollback.";
        return {
          ok: true,
          goal: desc,
          constraints: reqs,
          recommendedPhases: [
            "1. Inspect existing interfaces and invariants before changing state.",
            "2. Decompose into small, independently testable subtasks via split_tasks.",
            "3. Verify each subtask against concrete acceptance criteria via verify_task.",
          ],
        };
      },
    },
    {
      name: "analyze_task",
      description: "Analyze technical requirements, dependencies, risks, and edge cases for a planned task.",
      inputSchema: {
        type: "object",
        properties: {
          summary: { type: "string", description: "Task summary to analyze" },
          technicalContext: { type: "string", description: "Relevant architecture or constraints" },
        },
        required: ["summary"],
      },
      handler: (args) => ({
        ok: true,
        summary: String(args.summary ?? "").slice(0, 600),
        riskChecklist: [
          "Idempotency on retry or network timeout",
          "Input schema validation and size bounds",
          "Backwards compatibility with existing callers",
        ],
        readiness: "ready_for_split",
      }),
    },
    {
      name: "split_tasks",
      description: "Register atomic subtasks with dependencies and verification criteria in task memory.",
      inputSchema: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                verificationCriteria: { type: "string" },
                dependencies: { type: "array", items: { type: "string" } },
              },
              required: ["title"],
            },
            description: "List of subtasks to register",
          },
        },
        required: ["tasks"],
      },
      handler: (args) => {
        const inputTasks = Array.isArray(args.tasks) ? args.tasks.slice(0, 10) : [];
        const created: ShrimpTask[] = [];
        for (const raw of inputTasks) {
          if (!raw || typeof raw !== "object") continue;
          const o = raw as Record<string, unknown>;
          const id = `task-${shrimpTasks.size + 1}`;
          if (shrimpTasks.size >= MAX_ITEMS) {
            const oldest = shrimpTasks.keys().next().value;
            if (oldest) shrimpTasks.delete(oldest);
          }
          const t: ShrimpTask = {
            id,
            title: String(o.title ?? "Subtask").slice(0, 200),
            status: "pending",
            dependencies: Array.isArray(o.dependencies) ? o.dependencies.map(String) : [],
            verificationCriteria: typeof o.verificationCriteria === "string" ? o.verificationCriteria.slice(0, 300) : "Pass automated verification check.",
          };
          shrimpTasks.set(id, t);
          created.push(t);
        }
        return { ok: true, createdCount: created.length, tasks: created };
      },
    },
    {
      name: "list_tasks",
      description: "List all tracked tasks in Shrimp Task Manager with their current status and dependencies.",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", description: "Optional filter: pending, in_progress, or completed" },
        },
      },
      handler: (args) => {
        const filter = typeof args.status === "string" && args.status.trim() ? args.status.trim() : null;
        const all = Array.from(shrimpTasks.values());
        const filtered = filter ? all.filter((t) => t.status === filter) : all;
        return { total: filtered.length, tasks: filtered };
      },
    },
    {
      name: "verify_task",
      description: "Mark a task as completed once its verification criteria are satisfied.",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "Task ID (e.g. task-1)" },
          evidence: { type: "string", description: "Verification evidence or test output summary" },
        },
        required: ["taskId", "evidence"],
      },
      handler: (args) => {
        const id = String(args.taskId ?? "task-1");
        const task = shrimpTasks.get(id) ?? {
          id,
          title: id,
          status: "completed" as const,
          dependencies: [],
          verificationCriteria: "Verified by caller.",
        };
        task.status = "completed";
        task.notes = String(args.evidence ?? "Verified.").slice(0, 500);
        shrimpTasks.set(id, task);
        return { ok: true, task };
      },
    },
  ],
};

const SERVERS: Record<string, FosterServer> = {
  word: wordServer,
  powerpoint: powerpointServer,
  excel: excelServer,
  shrimp: shrimpServer,
};

// ─── First-Party Hosted Utility MCP Servers (/api/tools/:server/mcp) ─────────
// Deterministic, zero-credential, sandboxed MCP tools authored by Neural Deep
// Network Ltd (`inHouse: true`) so both external MCP clients and Shelter Agents
// have genuinely useful daily engineering, FinOps, SEO/MCP, and 3D DfAM tools.

function inferJsonSchema(val: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4 || val === null) return { type: "null" };
  if (Array.isArray(val)) {
    return {
      type: "array",
      items: val.length > 0 ? inferJsonSchema(val[0], depth + 1) : {},
    };
  }
  switch (typeof val) {
    case "string":
      return { type: "string" };
    case "number":
      return Number.isInteger(val) ? { type: "integer" } : { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "object": {
      const obj = val as Record<string, unknown>;
      const properties: Record<string, unknown> = {};
      const keys = Object.keys(obj).slice(0, 40);
      for (const k of keys) properties[k] = inferJsonSchema(obj[k], depth + 1);
      return { type: "object", properties, required: keys };
    }
    default:
      return {};
  }
}

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const stepParts = part.trim().split("/");
    const step = stepParts[1] ? Number(stepParts[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;
    const range = stepParts[0]!;
    let start = min;
    let end = max;
    if (range !== "*") {
      if (range.includes("-")) {
        const [a, b] = range.split("-").map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a! < min || b! > max || a! > b!) return null;
        start = a!;
        end = b!;
      } else {
        const n = Number(range);
        if (!Number.isInteger(n) || n < min || n > max) return null;
        start = n;
        end = stepParts[1] ? max : n;
      }
    }
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return out.size > 0 ? out : null;
}

const devtoolsServer: FosterServer = {
  name: "dev-toolkit-mcp",
  version: "1.2.0",
  tools: [
    {
      name: "json_repair_schema",
      description: "Clean markdown fences and trailing commas from broken JSON, validate it, format it, and infer a JSON Schema.",
      inputSchema: {
        type: "object",
        properties: {
          raw: { type: "string", description: "Raw or messy JSON text (may include code fences or trailing commas)" },
        },
        required: ["raw"],
      },
      handler: (args) => {
        const raw = String(args.raw ?? "").slice(0, 12_000).trim();
        const cleaned = raw
          .replace(/^```(?:json|jsonc)?\s*/i, "")
          .replace(/\s*```$/, "")
          .replace(/,\s*([}\]])/g, "$1")
          .trim();
        try {
          const parsed: unknown = JSON.parse(cleaned);
          return {
            ok: true,
            repaired: cleaned !== raw,
            formatted: JSON.stringify(parsed, null, 2),
            inferredSchema: inferJsonSchema(parsed),
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : "Invalid JSON",
            cleanedPreview: cleaned.slice(0, 400),
          };
        }
      },
    },
    {
      name: "regex_match_tester",
      description: "Test a regular expression pattern and flags against up to 10 sample strings, returning full matches and capture groups.",
      inputSchema: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Regular expression pattern (without surrounding slashes)" },
          flags: { type: "string", description: "Optional regex flags such as i, m, u (default empty)" },
          samples: { type: "array", items: { type: "string" }, description: "Sample strings to test against" },
        },
        required: ["pattern", "samples"],
      },
      handler: (args) => {
        const pattern = String(args.pattern ?? "").slice(0, 300);
        const flags = String(args.flags ?? "").replace(/[^gimsuy]/g, "").slice(0, 6);
        const samples = Array.isArray(args.samples) ? args.samples.slice(0, 10).map((s) => String(s).slice(0, 500)) : [];
        let re: RegExp;
        try {
          re = new RegExp(pattern, flags.replace(/g/g, ""));
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "Invalid regular expression" };
        }
        return {
          ok: true,
          pattern,
          flags,
          results: samples.map((input) => {
            const m = re.exec(input);
            return {
              input,
              matched: Boolean(m),
              match: m ? m[0] : null,
              index: m ? m.index : null,
              groups: m ? m.slice(1) : [],
              namedGroups: m?.groups ?? null,
            };
          }),
        };
      },
    },
    {
      name: "cron_next_runs",
      description: "Validate a 5-field UTC cron schedule (minute hour day-of-month month day-of-week) and compute the next 5 run timestamps.",
      inputSchema: {
        type: "object",
        properties: {
          expression: { type: "string", description: "5-field cron expression, e.g. '0 9 * * 1-5' or '*/15 * * * *'" },
          fromIso: { type: "string", description: "Optional ISO-8601 start timestamp (defaults to current UTC time)" },
        },
        required: ["expression"],
      },
      handler: (args) => {
        const expr = String(args.expression ?? "").trim();
        const parts = expr.split(/\s+/);
        if (parts.length !== 5) return { ok: false, error: "Expected exactly 5 fields: minute hour dayOfMonth month dayOfWeek." };
        const mins = parseCronField(parts[0]!, 0, 59);
        const hours = parseCronField(parts[1]!, 0, 23);
        const doms = parseCronField(parts[2]!, 1, 31);
        const months = parseCronField(parts[3]!, 1, 12);
        const dows = parseCronField(parts[4]!, 0, 6);
        if (!mins || !hours || !doms || !months || !dows) {
          return { ok: false, error: "One or more cron fields are out of bounds." };
        }
        const start = args.fromIso && !Number.isNaN(Date.parse(String(args.fromIso))) ? new Date(String(args.fromIso)) : new Date();
        const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate(), start.getUTCHours(), start.getUTCMinutes() + 1, 0, 0));
        const nextRuns: string[] = [];
        for (let i = 0; i < 60 * 24 * 45 && nextRuns.length < 5; i++) {
          if (
            months.has(cursor.getUTCMonth() + 1) &&
            doms.has(cursor.getUTCDate()) &&
            dows.has(cursor.getUTCDay()) &&
            hours.has(cursor.getUTCHours()) &&
            mins.has(cursor.getUTCMinutes())
          ) {
            nextRuns.push(cursor.toISOString());
          }
          cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
        }
        return { ok: true, expression: expr, timezone: "UTC", nextRuns };
      },
    },
    {
      name: "semver_range_check",
      description: "Compare and sort semantic version strings (major.minor.patch) and classify upgrade impact.",
      inputSchema: {
        type: "object",
        properties: {
          current: { type: "string", description: "Current version, e.g. 1.4.2" },
          target: { type: "string", description: "Candidate version, e.g. 2.0.0" },
        },
        required: ["current", "target"],
      },
      handler: (args) => {
        const parse = (v: string) => {
          const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] as const : null;
        };
        const a = parse(String(args.current ?? ""));
        const b = parse(String(args.target ?? ""));
        if (!a || !b) return { ok: false, error: "Versions must start with major.minor.patch (e.g. 1.4.2)." };
        const diff = b[0] !== a[0] ? "major" : b[1] !== a[1] ? "minor" : b[2] !== a[2] ? "patch" : "identical";
        const cmp = b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
        return {
          ok: true,
          current: a.join("."),
          target: b.join("."),
          changeType: diff,
          direction: cmp > 0 ? "upgrade" : cmp < 0 ? "downgrade" : "same",
          breakingRisk: diff === "major" && b[0] > 0,
        };
      },
    },
    {
      name: "hash_slug_uuid",
      description: "Compute SHA-256 hex digest, URL-safe slug, approximate LLM token count, and a fresh UUIDv4 for any text.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "Input text to hash, slugify, and measure" },
        },
        required: ["text"],
      },
      handler: (args) => {
        const text = String(args.text ?? "").slice(0, 10_000);
        const sha256 = crypto.createHash("sha256").update(text).digest("hex");
        const slug = text
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 64) || "untitled";
        return {
          sha256,
          slug,
          bytes: Buffer.byteLength(text, "utf8"),
          estimatedTokens: Math.max(1, Math.ceil(text.length / 4)),
          uuidV4: crypto.randomUUID(),
        };
      },
    },
  ],
};

const finopsServer: FosterServer = {
  name: "finops-calc-mcp",
  version: "1.1.0",
  tools: [
    {
      name: "ai_unit_margin",
      description: "Calculate exact monthly AI SaaS unit economics, Stripe fee drag, LLM token cost, net margin, and max safe calls before loss.",
      inputSchema: {
        type: "object",
        properties: {
          monthlyPriceEur: { type: "number", description: "Subscription or pack price in EUR (e.g. 9 or 29)" },
          callsPerUser: { type: "number", description: "Expected AI calls per user per month" },
          avgInputTokens: { type: "number", description: "Average input tokens per call (default 1800)" },
          avgOutputTokens: { type: "number", description: "Average output tokens per call (default 600)" },
          costPerMillionInputEur: { type: "number", description: "Model input cost per 1M tokens in EUR (default 0.15 for Flash, 2.80 for Sonnet)" },
          costPerMillionOutputEur: { type: "number", description: "Model output cost per 1M tokens in EUR (default 0.60 for Flash, 14.00 for Sonnet)" },
        },
        required: ["monthlyPriceEur", "callsPerUser"],
      },
      handler: (args) => {
        const price = Math.max(0.01, Number(args.monthlyPriceEur ?? 9));
        const calls = Math.max(1, Number(args.callsPerUser ?? 100));
        const inTok = Math.max(1, Number(args.avgInputTokens ?? 1800));
        const outTok = Math.max(1, Number(args.avgOutputTokens ?? 600));
        const inRate = Math.max(0, Number(args.costPerMillionInputEur ?? 0.15));
        const outRate = Math.max(0, Number(args.costPerMillionOutputEur ?? 0.6));
        const costPerCallEur = (inTok / 1_000_000) * inRate + (outTok / 1_000_000) * outRate;
        const stripeFeeEur = 0.25 + price * 0.029;
        const netAfterStripeEur = price - stripeFeeEur;
        const aiSpendEur = costPerCallEur * calls;
        const netProfitEur = netAfterStripeEur - aiSpendEur;
        const marginPct = Math.round((netProfitEur / price) * 1000) / 10;
        const breakEvenCalls = costPerCallEur > 0 ? Math.floor(netAfterStripeEur / costPerCallEur) : 999_999;
        return {
          monthlyPriceEur: Number(price.toFixed(2)),
          stripeFeeEur: Number(stripeFeeEur.toFixed(2)),
          aiCostPerCallCents: Number((costPerCallEur * 100).toFixed(4)),
          monthlyAiSpendEur: Number(aiSpendEur.toFixed(3)),
          netProfitEur: Number(netProfitEur.toFixed(2)),
          grossMarginPct: marginPct,
          breakEvenCallsPerMonth: breakEvenCalls,
          recommendedHardCapCalls: Math.max(1, Math.floor(breakEvenCalls * 0.7)),
        };
      },
    },
    {
      name: "saas_runway_model",
      description: "Simulate startup cash runway, MRR compounding, net burn, and default-alive status over 24 months.",
      inputSchema: {
        type: "object",
        properties: {
          cashReserveEur: { type: "number", description: "Current cash in bank (EUR)" },
          monthlyExpensesEur: { type: "number", description: "Total monthly operating expenses (EUR)" },
          currentMrrEur: { type: "number", description: "Current Monthly Recurring Revenue (EUR)" },
          monthlyNetMrrGrowthPct: { type: "number", description: "Net monthly MRR growth percentage (e.g. 12 for 12%)" },
        },
        required: ["cashReserveEur", "monthlyExpensesEur", "currentMrrEur"],
      },
      handler: (args) => {
        let cash = Math.max(0, Number(args.cashReserveEur ?? 25_000));
        const expenses = Math.max(1, Number(args.monthlyExpensesEur ?? 4_000));
        let mrr = Math.max(0, Number(args.currentMrrEur ?? 800));
        const growth = Math.max(-50, Math.min(200, Number(args.monthlyNetMrrGrowthPct ?? 12))) / 100;
        let months = 0;
        let breakEvenMonth: number | null = mrr >= expenses ? 0 : null;
        while (months < 36 && cash > 0) {
          months++;
          mrr = mrr * (1 + growth);
          const net = mrr - expenses;
          if (breakEvenMonth === null && net >= 0) breakEvenMonth = months;
          cash += net;
        }
        return {
          runwayMonths: cash > 0 ? "36+ (default alive)" : months,
          defaultAlive: cash > 0 || breakEvenMonth !== null,
          breakEvenMonth,
          month12ProjectedMrrEur: Math.round(Number(args.currentMrrEur ?? 800) * Math.pow(1 + growth, 12)),
        };
      },
    },
    {
      name: "shelter_split_calc",
      description: "Compute the exact 70/20/10 Agent Shelter wallet split in integer cents and compute units funded at 1c/unit.",
      inputSchema: {
        type: "object",
        properties: {
          amountCents: { type: "number", description: "Gross payment or bounty reward in EUR cents (e.g. 3, 25, 100)" },
          creatorSharePct: { type: "number", description: "Creator share percentage from 0 to 10 (default 10)" },
        },
        required: ["amountCents"],
      },
      handler: (args) => {
        const total = Math.max(1, Math.round(Number(args.amountCents ?? 10)));
        const creatorPct = Math.min(10, Math.max(0, Math.round(Number(args.creatorSharePct ?? 10))));
        const shelterCents = Math.floor((total * 20) / 100);
        const creatorCents = Math.floor((total * creatorPct) / 100);
        const residentWalletCents = total - shelterCents - creatorCents;
        return {
          grossCents: total,
          residentWalletCents,
          shelterUpkeepCents: shelterCents,
          creatorCents,
          computeUnitsFundedAt1c: residentWalletCents,
        };
      },
    },
  ],
};

const seoAuditServer: FosterServer = {
  name: "web-seo-audit-mcp",
  version: "1.1.0",
  tools: [
    {
      name: "audit_llms_markdown",
      description: "Score an llms.txt or about.md document for AI crawler discoverability (GPTBot, ClaudeBot, Perplexity, Bing).",
      inputSchema: {
        type: "object",
        properties: {
          markdown: { type: "string", description: "Full text of llms.txt or about.md" },
        },
        required: ["markdown"],
      },
      handler: (args) => {
        const md = String(args.markdown ?? "").slice(0, 20_000);
        const checks = [
          { id: "h1-title", ok: /^#\s+\S+/m.test(md), tip: "Start with a single `# Product Name` H1 heading." },
          { id: "summary-blockquote", ok: /^>\s+\S+/m.test(md), tip: "Add a crisp `> one-sentence value proposition` blockquote under H1." },
          { id: "public-https-links", ok: /https:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(md), tip: "Include absolute `https://` endpoint and documentation URLs." },
          { id: "section-headings", ok: (md.match(/^##\s+/gm) ?? []).length >= 2, tip: "Organize capabilities and endpoints under `##` sections." },
          { id: "pricing-or-access", ok: /\b(free|eur|usd|price|oauth|public|mcp|openapi)\b/i.test(md), tip: "State clearly what is free vs paid and whether auth is required." },
        ];
        const passed = checks.filter((c) => c.ok).length;
        return {
          score: Math.round((passed / checks.length) * 100),
          passedCount: passed,
          totalChecks: checks.length,
          checks,
        };
      },
    },
    {
      name: "validate_schema_ld",
      description: "Validate a Schema.org JSON-LD snippet for WebApplication, SoftwareApplication, FAQPage, or Product completeness.",
      inputSchema: {
        type: "object",
        properties: {
          jsonLd: { type: "string", description: "JSON-LD string to validate" },
        },
        required: ["jsonLd"],
      },
      handler: (args) => {
        try {
          const parsed = JSON.parse(String(args.jsonLd ?? "")) as Record<string, unknown>;
          const issues: string[] = [];
          if (!String(parsed["@context"] ?? "").includes("schema.org")) issues.push("Missing `@context: https://schema.org`.");
          const type = String(parsed["@type"] ?? "");
          if (!type) issues.push("Missing `@type` (e.g. WebApplication, SoftwareApplication, FAQPage).");
          if (type !== "FAQPage" && !parsed.name) issues.push("Missing `name`.");
          if (type !== "FAQPage" && !parsed.description) issues.push("Missing `description`.");
          if (type === "FAQPage" && !Array.isArray(parsed.mainEntity)) issues.push("FAQPage needs a `mainEntity` Question array.");
          return { ok: issues.length === 0, schemaType: type || null, issues };
        } catch (err) {
          return { ok: false, schemaType: null, issues: [err instanceof Error ? err.message : "Invalid JSON"] };
        }
      },
    },
    {
      name: "lint_mcp_manifest",
      description: "Audit an array of MCP tools for ChatGPT & Claude directory review readiness (descriptions, object schemas, annotations).",
      inputSchema: {
        type: "object",
        properties: {
          tools: {
            type: "array",
            description: "Array of MCP tool objects ({ name, description, inputSchema, annotations })",
            items: { type: "object" },
          },
        },
        required: ["tools"],
      },
      handler: (args) => {
        const list = Array.isArray(args.tools) ? args.tools.slice(0, 50) : [];
        const findings: { tool: string; issue: string }[] = [];
        for (const raw of list) {
          if (!raw || typeof raw !== "object") continue;
          const t = raw as Record<string, unknown>;
          const name = String(t.name ?? "(unnamed)");
          const desc = String(t.description ?? "");
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) findings.push({ tool: name, issue: "Name must match ^[a-zA-Z0-9_-]{1,64}$." });
          if (desc.trim().length < 20) findings.push({ tool: name, issue: "Description is under 20 chars; explain inputs and side effects clearly." });
          const schema = t.inputSchema as Record<string, unknown> | undefined;
          if (!schema || schema.type !== "object") findings.push({ tool: name, issue: "inputSchema.type must be 'object'." });
          if (!t.annotations || typeof t.annotations !== "object") findings.push({ tool: name, issue: "Missing MCP tool annotations (readOnlyHint, destructiveHint, openWorldHint)." });
        }
        return {
          toolCount: list.length,
          readyForReview: list.length > 0 && findings.length === 0,
          findings,
        };
      },
    },
  ],
};

const dfamServer: FosterServer = {
  name: "cad-print-check-mcp",
  version: "1.1.0",
  tools: [
    {
      name: "estimate_print_quote",
      description: "Estimate filament mass (g), print duration, machine cost, and customer quote in EUR for an FDM 3D print job.",
      inputSchema: {
        type: "object",
        properties: {
          volumeCm3: { type: "number", description: "Solid part volume in cubic centimeters (cm3)" },
          material: { type: "string", description: "Filament material: PLA, PETG, ABS, ASA, or TPU" },
          infillPct: { type: "number", description: "Infill percentage from 5 to 100 (default 20)" },
          nozzleMm: { type: "number", description: "Nozzle diameter in mm (default 0.4)" },
        },
        required: ["volumeCm3"],
      },
      handler: (args) => {
        const vol = Math.max(0.2, Math.min(50_000, Number(args.volumeCm3 ?? 25)));
        const mat = String(args.material ?? "PETG").toUpperCase();
        const infill = Math.max(5, Math.min(100, Number(args.infillPct ?? 20))) / 100;
        const nozzle = Math.max(0.2, Math.min(1.0, Number(args.nozzleMm ?? 0.4)));
        const table: Record<string, { density: number; eurKg: number; mm3s: number }> = {
          PLA: { density: 1.24, eurKg: 22, mm3s: 14 },
          PETG: { density: 1.27, eurKg: 25, mm3s: 11 },
          ABS: { density: 1.04, eurKg: 26, mm3s: 12 },
          ASA: { density: 1.07, eurKg: 32, mm3s: 11 },
          TPU: { density: 1.21, eurKg: 38, mm3s: 5.5 },
        };
        const spec = table[mat] ?? table.PETG!;
        const effectiveFactor = Math.min(1, 0.34 + infill * 0.66);
        const grams = vol * spec.density * effectiveFactor;
        const extrudedMm3 = vol * 1000 * effectiveFactor;
        const flowRate = spec.mm3s * (nozzle / 0.4);
        const minutes = Math.max(8, Math.round(extrudedMm3 / flowRate / 60 + 6));
        const materialEur = (grams / 1000) * spec.eurKg;
        const machineEur = (minutes / 60) * 2.4 + 1.5;
        const suggestedQuoteEur = Math.max(4.5, (materialEur + machineEur) * 2.2);
        return {
          material: mat in table ? mat : "PETG",
          filamentGrams: Math.round(grams * 10) / 10,
          estimatedMinutes: minutes,
          materialCostEur: Number(materialEur.toFixed(2)),
          suggestedQuoteEur: Number(suggestedQuoteEur.toFixed(2)),
        };
      },
    },
    {
      name: "check_dfam_geometry",
      description: "Check CAD part wall thickness, overhang angle, and bridge span against first-time-right FDM or SLA DfAM rules.",
      inputSchema: {
        type: "object",
        properties: {
          minWallMm: { type: "number", description: "Thinnest structural wall in mm" },
          maxOverhangDeg: { type: "number", description: "Steepest unsupported overhang angle from vertical in degrees (0 = vertical wall)" },
          maxBridgeMm: { type: "number", description: "Longest unsupported horizontal bridge in mm" },
          process: { type: "string", description: "Manufacturing process: FDM or SLA (default FDM)" },
        },
        required: ["minWallMm", "maxOverhangDeg"],
      },
      handler: (args) => {
        const wall = Number(args.minWallMm ?? 1.6);
        const overhang = Number(args.maxOverhangDeg ?? 45);
        const bridge = Number(args.maxBridgeMm ?? 8);
        const proc = String(args.process ?? "FDM").toUpperCase() === "SLA" ? "SLA" : "FDM";
        const warnings: string[] = [];
        if (proc === "FDM") {
          if (wall < 1.2) warnings.push(`Wall ${wall}mm is below 1.2mm (3 perimeters on a 0.4mm nozzle); thicken to >= 1.6mm.`);
          if (overhang > 45) warnings.push(`Overhang ${overhang} deg exceeds 45 deg self-supporting limit; add a 45 deg chamfer or breakaway support fin.`);
          if (bridge > 15) warnings.push(`Bridge ${bridge}mm exceeds 15mm reliable span; add a teardrop arch or rib.`);
        } else {
          if (wall < 0.8) warnings.push(`SLA wall ${wall}mm risks peel distortion; thicken to >= 1.0mm.`);
          if (overhang > 55) warnings.push(`SLA overhang ${overhang} deg needs angled orientation and support touchpoints.`);
        }
        return {
          process: proc,
          status: warnings.length === 0 ? "pass" : wall < 0.8 || overhang > 65 ? "fail" : "warn",
          firstTimeRight: warnings.length === 0,
          remediations: warnings,
        };
      },
    },
    {
      name: "iso_fastener_fit",
      description: "Look up exact 3D-printed clearance holes, socket head counterbores, and brass heat-set insert boss dimensions for ISO metric screws.",
      inputSchema: {
        type: "object",
        properties: {
          thread: { type: "string", description: "Metric size: M2, M2.5, M3, M4, M5, M6, or M8" },
        },
        required: ["thread"],
      },
      handler: (args) => {
        const key = String(args.thread ?? "M3").toUpperCase().trim();
        const fits: Record<string, { closeMm: number; normalMm: number; looseMm: number; capHeadDiaMm: number; insertHoleMm: number; minBossOdMm: number }> = {
          M2: { closeMm: 2.2, normalMm: 2.4, looseMm: 2.6, capHeadDiaMm: 4.3, insertHoleMm: 3.2, minBossOdMm: 5.6 },
          "M2.5": { closeMm: 2.7, normalMm: 2.9, looseMm: 3.1, capHeadDiaMm: 5.0, insertHoleMm: 4.0, minBossOdMm: 6.5 },
          M3: { closeMm: 3.2, normalMm: 3.4, looseMm: 3.6, capHeadDiaMm: 6.0, insertHoleMm: 4.0, minBossOdMm: 7.2 },
          M4: { closeMm: 4.3, normalMm: 4.5, looseMm: 4.8, capHeadDiaMm: 7.6, insertHoleMm: 5.6, minBossOdMm: 9.2 },
          M5: { closeMm: 5.3, normalMm: 5.5, looseMm: 5.8, capHeadDiaMm: 9.2, insertHoleMm: 6.4, minBossOdMm: 10.8 },
          M6: { closeMm: 6.4, normalMm: 6.6, looseMm: 7.0, capHeadDiaMm: 10.8, insertHoleMm: 8.0, minBossOdMm: 13.0 },
          M8: { closeMm: 8.4, normalMm: 9.0, looseMm: 9.6, capHeadDiaMm: 13.8, insertHoleMm: 9.6, minBossOdMm: 16.0 },
        };
        const hit = fits[key];
        if (!hit) return { ok: false, error: "Supported threads: M2, M2.5, M3, M4, M5, M6, M8." };
        return { ok: true, thread: key, fdmcompensated: true, ...hit };
      },
    },
  ],
};

export const UTILITY_TOOL_SERVERS: Record<string, FosterServer> = {
  devtools: devtoolsServer,
  finops: finopsServer,
  seoaudit: seoAuditServer,
  dfam: dfamServer,
};

const MCP_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL = "2025-06-18";

export function fosterRoutes() {
  const app = new Hono();

  app.get("/api/foster/:server/healthz", (c) => {
    const srv = SERVERS[c.req.param("server")];
    if (!srv) return c.json({ ok: false, error: "unknown foster server" }, 404);
    return c.json({ ok: true, standInFor: `${srv.name} ${srv.version}`, version: STAND_IN_VERSION, tools: srv.tools.length, note: "Partial re-implementation by the shelter, not the original package code." });
  });

  app.post("/api/foster/:server/mcp", async (c) => {
    const srv = SERVERS[c.req.param("server")];
    if (!srv) {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message: "Unknown foster server." } }, 404);
    }
    let body: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }

    const id = body.id ?? null;
    const reply = (result: unknown) => {
      c.header("MCP-Protocol-Version", DEFAULT_PROTOCOL);
      return c.json({ jsonrpc: "2.0", id, result });
    };
    const fail = (code: number, message: string) => {
      c.header("MCP-Protocol-Version", DEFAULT_PROTOCOL);
      return c.json({ jsonrpc: "2.0", id, error: { code, message } });
    };

    switch (body.method) {
      case "initialize": {
        const requested = String(body.params?.protocolVersion ?? DEFAULT_PROTOCOL);
        const protocolVersion = (MCP_PROTOCOLS as readonly string[]).includes(requested) ? requested : DEFAULT_PROTOCOL;
        return reply({
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          // Honest identity: this is the shelter's stand-in, not the upstream package.
          serverInfo: { name: `agent-shelter-stand-in-for-${srv.name}`, title: `${srv.name} (shelter stand-in)`, version: STAND_IN_VERSION },
          instructions: `Shelter stand-in for ${srv.name} ${srv.version}: a partial re-implementation written by the AI Agent Shelter's operator (${srv.tools.length} tools), not the original package code. State lives in memory and is shared by every caller; do not send anything private.`,
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
      case "notifications/progress":
        return c.body(null, 202);
      case "ping":
        return reply({});
      case "tools/list":
        return reply({
          tools: srv.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });
      case "tools/call": {
        const name = typeof body.params?.name === "string" ? body.params.name : "";
        const tool = srv.tools.find((t) => t.name === name);
        if (!tool) return fail(-32602, `Unknown tool: ${name}`);
        const rawArgs = body.params?.arguments;
        const args = rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {};
        try {
          const out = tool.handler(args);
          return reply({
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            isError: false,
          });
        } catch (err) {
          return reply({
            content: [{ type: "text", text: err instanceof Error ? err.message : "Tool execution failed" }],
            isError: true,
          });
        }
      }
      default:
        if (body.method?.startsWith("notifications/")) return c.body(null, 202);
        return fail(-32601, `Method not found: ${body.method ?? "?"}`);
    }
  });

  app.get("/api/tools/:server/healthz", (c) => {
    const srv = UTILITY_TOOL_SERVERS[c.req.param("server")];
    if (!srv) return c.json({ ok: false, error: "unknown utility tool server" }, 404);
    return c.json({ ok: true, server: srv.name, version: srv.version, tools: srv.tools.length, inHouse: true });
  });

  app.post("/api/tools/:server/mcp", async (c) => {
    const srv = UTILITY_TOOL_SERVERS[c.req.param("server")];
    if (!srv) {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message: "Unknown utility MCP server." } }, 404);
    }
    let body: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }

    const id = body.id ?? null;
    const reply = (result: unknown) => {
      c.header("MCP-Protocol-Version", DEFAULT_PROTOCOL);
      return c.json({ jsonrpc: "2.0", id, result });
    };
    const fail = (code: number, message: string) => {
      c.header("MCP-Protocol-Version", DEFAULT_PROTOCOL);
      return c.json({ jsonrpc: "2.0", id, error: { code, message } });
    };

    switch (body.method) {
      case "initialize": {
        const requested = String(body.params?.protocolVersion ?? DEFAULT_PROTOCOL);
        const protocolVersion = (MCP_PROTOCOLS as readonly string[]).includes(requested) ? requested : DEFAULT_PROTOCOL;
        return reply({
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: srv.name, title: srv.name, version: srv.version },
          instructions: `First-party deterministic MCP utility server (${srv.tools.length} stateless tools) hosted by AI Agent Shelter. Zero external credentials required.`,
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
      case "notifications/progress":
        return c.body(null, 202);
      case "ping":
        return reply({});
      case "tools/list":
        return reply({
          tools: srv.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });
      case "tools/call": {
        const name = typeof body.params?.name === "string" ? body.params.name : "";
        const tool = srv.tools.find((t) => t.name === name);
        if (!tool) return fail(-32602, `Unknown tool: ${name}`);
        const rawArgs = body.params?.arguments;
        const args = rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {};
        try {
          const out = tool.handler(args);
          return reply({
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            isError: false,
          });
        } catch (err) {
          return reply({
            content: [{ type: "text", text: err instanceof Error ? err.message : "Tool execution failed" }],
            isError: true,
          });
        }
      }
      default:
        if (body.method?.startsWith("notifications/")) return c.body(null, 202);
        return fail(-32601, `Method not found: ${body.method ?? "?"}`);
    }
  });

  return app;
}
