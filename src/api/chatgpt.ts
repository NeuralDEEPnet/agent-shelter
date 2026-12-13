import { z } from "zod";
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
      if (data === null) return { isError: true, content: [{ type: "text", text: "Resident unavailable." }] };
      return { content: [{ type: "text", text: JSON.stringify(data) }] };
    },
  };
}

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
