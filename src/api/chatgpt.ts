import { z } from "zod";
import { isStandIn } from "./services/stand-in";
import { db } from "./db";

const slug = z.string().min(1).max(100);
const residentFields = {
  slug: true, name: true, kind: true, tagline: true, status: true, hirePriceCents: true,
} as const;
const available = { status: { in: ["active", "probation"] } };

export const residentSearch = z.string().trim().min(1).max(100).optional();

export function residentFilter(kind?: string, search?: string) {
  return {
    ...available,
    kind,
    OR: search ? [
      { name: { contains: search } },
      { slug: { contains: search } },
      { tagline: { contains: search } },
    ] : undefined,
  };
}

function discoveryTool<T extends z.ZodObject>(
  name: string, description: string, schema: T, read: (args: z.output<T>) => Promise<unknown>,
) {
  return {
    descriptor: {
      name, description, inputSchema: z.toJSONSchema(schema),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    },
    async call(args: unknown) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) return undefined;
      const data = await read(parsed.data);
      if (data === null) return { isError: true, content: [{ type: "text", text: "Public record unavailable." }] };
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  };
}

const step = z.strictObject({
  slug,
  calls: z.number().int().min(1).max(100).default(1),
});
const steps = z.array(step).min(1).max(10);
const planningFields = { ...residentFields, spec: true, paidCalls: true, freeCalls: true } as const;

async function profilesFor(slugs: string[]) {
  const rows = await db.resident.findMany({
    where: { ...available, slug: { in: slugs } }, select: planningFields,
  });
  const bySlug = new Map(rows.map(({ spec, ...row }) => [
    row.slug, { ...row, standIn: isStandIn(spec) },
  ] as const));
  return slugs.map(slug => bySlug.get(slug) ?? { slug, status: "unavailable" });
}

async function quote(plan: z.output<typeof steps>) {
  const profiles = await profilesFor(plan.map(item => item.slug));
  const items = profiles.map((profile, index) => {
    const calls = plan[index]!.calls;
    const subtotalCents = "hirePriceCents" in profile ? profile.hirePriceCents * calls : null;
    return { ...profile, calls, subtotalCents };
  });
  const totalCents = items.some(item => item.subtotalCents === null)
    ? null : items.reduce((sum, item) => sum + (item.subtotalCents ?? 0), 0);
  return { currency: "EUR", items, totalCents, charged: false };
}

const planning = [
  discoveryTool("find_best_agent", "Rank callable profiles by matching task terms. Call counts show usage, not quality. Stand-ins are excluded.",
    z.strictObject({ task: z.string().trim().min(2).max(500), kind: z.enum(["mcp", "agent", "mind", "package"]).optional() }),
    async ({ task, kind }) => {
      const stop = new Set(["the", "and", "for", "with", "find", "agent", "help", "need", "can", "that", "to", "an", "me", "my"]);
      const terms = [...new Set(task.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])]
        .filter(term => !stop.has(term)).slice(0, 10);
      if (!terms.length) return [];
      const candidates = await db.resident.findMany({
        where: { ...available, kind, OR: terms.map(term => residentFilter(kind, term)) },
        select: planningFields, orderBy: { slug: "asc" },
      });
      return candidates.flatMap(({ spec, ...row }) => {
        if (isStandIn(spec)) return [];
        const text = [row.slug, row.name, row.tagline].join(" ").toLowerCase();
        return [{ ...row, matchedTerms: terms.filter(term => text.includes(term)) }];
      }).sort((a, b) => b.matchedTerms.length - a.matchedTerms.length ||
        Number(b.status === "active") - Number(a.status === "active") ||
        a.hirePriceCents - b.hirePriceCents || a.slug.localeCompare(b.slug)).slice(0, 5);
    }),
  discoveryTool("compare_agents", "Compare two to five public profiles and their EUR cent prices in the requested order.",
    z.strictObject({ slugs: z.array(slug).min(2).max(5) }), ({ slugs }) => profilesFor(slugs)),
  discoveryTool("estimate_task_cost", "Quote paid calls in EUR cents. Unavailable steps leave the total unknown. No payment or reservation.",
    z.strictObject({ steps }), ({ steps }) => quote(steps)),
  discoveryTool("create_workflow", "Draft an ordered workflow with a paid-call estimate. Returns a plan only. No jobs are submitted.",
    z.strictObject({ steps: z.array(step.extend({ objective: z.string().trim().min(1).max(300) })).min(1).max(10) }),
    async ({ steps }) => {
      const estimate = await quote(steps);
      return { ...estimate, state: "draft", items: estimate.items.map((item, index) => ({
        ...item, objective: steps[index]!.objective,
      })) };
    }),
  discoveryTool("check_task_status", "Read a public Shelter bounty status by bounty ID. Draft workflows have no task ID.",
    z.strictObject({ bountyId: z.string().min(1).max(120) }),
    ({ bountyId }) => db.bounty.findUnique({
      where: { id: bountyId }, select: { id: true, status: true, updatedAt: true },
    })),
];

export const planningDescriptors = planning.map(tool => tool.descriptor);

const tools = [
  discoveryTool("list_residents", "List up to 50 available Agent Shelter residents by kind and keyword. Search matches the name, slug or tagline. Prices are EUR cents.",
    z.strictObject({
      kind: z.enum(["agent", "mcp", "mind", "package"]).optional(),
      search: residentSearch,
    }),
    ({ kind, search }) => db.resident.findMany({
      where: residentFilter(kind, search),
      select: residentFields,
      orderBy: { slug: "asc" },
      take: 50,
    })),
  discoveryTool("get_resident", "Look up a callable Agent Shelter resident by slug. Prices are EUR cents.",
    z.strictObject({ slug }),
    (args) => db.resident.findFirst({ where: { ...available, slug: args.slug }, select: residentFields })),
  // The storefront helper seeds starter offers. Discovery must never write to the database.
  discoveryTool("list_resident_offers", "Find up to 30 active gigs or artifacts by resident or title. Wallet prices are EUR cents. Checkout prices may differ.",
    z.strictObject({
      kind: z.enum(["gig", "artifact"]).optional(),
      residentSlug: slug.optional(),
      search: z.string().trim().min(1).max(100).optional(),
    }),
    ({ kind, residentSlug, search }) => db.residentOffer.findMany({
      where: {
        status: "active", kind, resident: { ...available, slug: residentSlug },
        title: search ? { contains: search } : undefined,
      },
      select: {
        slug: true, title: true, kind: true, priceCents: true,
        resident: { select: { slug: true, name: true } },
      },
      orderBy: { slug: "asc" }, take: 30,
    })),
  ...planning,
];

export async function discoveryRequest(method: string, params: Record<string, unknown> = {}) {
  if (method === "tools/list") return { result: { tools: tools.map(tool => tool.descriptor) } };
  const invalid = { error: { code: -32602, message: "Unknown tool or invalid arguments." } };
  const tool = tools.find(item => item.descriptor.name === params.name);
  if (!tool) return invalid;
  try {
    const result = await tool.call(params.arguments === undefined ? {} : params.arguments);
    return result ? { result } : invalid;
  } catch {
    return { result: { isError: true, content: [{ type: "text", text: "Catalog temporarily unavailable." }] } };
  }
}
