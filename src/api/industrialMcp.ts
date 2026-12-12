import { z } from "zod";
import { fitInput } from "./industrialProfiles";

const fit = fitInput.safeExtend({
  requestKey: z.string().regex(/^[\w-]{12,100}$/),
});
const empty = z.object({}).strict();
const tools = [
  {
    name: "industrial_plan",
    description: "List sandbox profiles and shared monthly check cap.",
    inputSchema: z.toJSONSchema(empty),
  },
  {
    name: "industrial_usage",
    description: "Read shared test usage and allowed profiles.",
    inputSchema: z.toJSONSchema(empty),
  },
  {
    name: "industrial_fit",
    description:
      "Consume one sandbox check. Use a fresh UUID requestKey per job and reuse on retry. Supply XYZ in mm, fixed orientation. Optional bayMm and marginPerSideMm check installation space. Bounds only, no safety or manufacturing approval.",
    inputSchema: z.toJSONSchema(fit),
  },
];
const message = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
export function industrialMcp(
  send: (request: Request) => Promise<Response> | Response,
  token: string,
) {
  return async (line: string) => {
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
    }
    const parsed = message.safeParse(raw);
    const base = { jsonrpc: "2.0", id: parsed.data?.id ?? null };
    const error = (code: number, message: string) => ({
      ...base,
      error: { code, message },
    });
    if (!parsed.success) return error(-32600, "Invalid request");
    const { method, params, id } = parsed.data;
    if (id === undefined) return;
    const ok = (result: unknown) => ({ ...base, result });
    if (method === "initialize")
      return ok({
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "industrial-pass-sandbox", version: "0.2.0" },
      });
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools });
    if (method !== "tools/call") return error(-32601, "Unknown method");
    const call = z
      .object({
        name: z.enum(["industrial_plan", "industrial_usage", "industrial_fit"]),
        arguments: z.unknown().optional(),
      })
      .safeParse(params);
    if (!call.success) return error(-32602, "Invalid tool");
    const name = call.data.name;
    const args = call.data.arguments ?? {};
    const headers = new Headers();
    let body;
    if (name === "industrial_fit") {
      const valid = fit.safeParse(args);
      if (!valid.success) return error(-32602, "Invalid fit arguments");
      const { requestKey, ...dimensions } = valid.data;
      headers.set("Idempotency-Key", requestKey);
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(dimensions);
    } else if (!empty.safeParse(args).success)
      return error(-32602, "Expected empty arguments");
    if (name !== "industrial_plan")
      headers.set("Authorization", "Bearer " + token);
    try {
      const response = await send(
        new Request("http://localhost/" + name.slice("industrial_".length), {
          method: body ? "POST" : "GET",
          headers,
          body,
        }),
      );
      const value = await response.json();
      return ok({
        isError: !response.ok,
        content: [{ type: "text", text: JSON.stringify(value) }],
        structuredContent: value,
      });
    } catch {
      return error(-32603, "Gateway unavailable");
    }
  };
}
