import { Hono } from "hono";
import { SERVERS, STAND_IN_VERSION, UTILITY_TOOL_SERVERS } from "@/api/services/foster-servers";

// Keep the existing public export, but RPC/domain services import the router-free
// registry directly. This module alone owns HTTP transport and Hono's type graph.
export { UTILITY_TOOL_SERVERS } from "@/api/services/foster-servers";

const MCP_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL = "2025-06-18";

export function fosterRoutes() {
  const app = new Hono();
  for (const family of ["foster", "tools"] as const) {
    const servers = family === "foster" ? SERVERS : UTILITY_TOOL_SERVERS;
    app.get(`/api/${family}/:server/healthz`, (c) => {
      const srv = servers[c.req.param("server")];
      if (!srv) return c.json({ ok: false, error: family === "foster" ? "unknown foster server" : "unknown utility tool server" }, 404);
      return family === "foster"
        ? c.json({ ok: true, standInFor: `${srv.name} ${srv.version}`, version: STAND_IN_VERSION, tools: srv.tools.length, note: "Partial re-implementation by the shelter, not the original package code." })
        : c.json({ ok: true, server: srv.name, version: srv.version, tools: srv.tools.length, inHouse: true });
    });
    app.post(`/api/${family}/:server/mcp`, async (c) => {
      const srv = servers[c.req.param("server")];
      if (!srv) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message: family === "foster" ? "Unknown foster server." : "Unknown utility MCP server." } }, 404);
      let body: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
      try {
        body = await c.req.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid JSON-RPC body");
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
            serverInfo: family === "foster"
              ? { name: `agent-shelter-stand-in-for-${srv.name}`, title: `${srv.name} (shelter stand-in)`, version: STAND_IN_VERSION }
              : { name: srv.name, title: srv.name, version: srv.version },
            instructions: family === "foster"
              ? `Shelter stand-in for ${srv.name} ${srv.version}: a partial re-implementation written by the AI Agent Shelter's operator (${srv.tools.length} tools), not the original package code. State lives in memory and is shared by every caller; do not send anything private.`
              : `First-party deterministic MCP utility server (${srv.tools.length} stateless tools) hosted by AI Agent Shelter. Zero external credentials required.`,
          });
        }
        case "notifications/initialized":
        case "notifications/cancelled":
        case "notifications/progress":
          return c.body(null, 202);
        case "ping": return reply({});
        case "tools/list": return reply({ tools: srv.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
        case "tools/call": {
          const name = typeof body.params?.name === "string" ? body.params.name : "";
          const tool = srv.tools.find((t) => t.name === name);
          if (!tool) return fail(-32602, `Unknown tool: ${name}`);
          const rawArgs = body.params?.arguments;
          const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
          try {
            const out = tool.handler(args);
            return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }], isError: out.ok === false });
          } catch {
            return reply({ content: [{ type: "text", text: "Tool execution failed. Check the documented input fields." }], isError: true });
          }
        }
        default:
          if (typeof body.method === "string" && body.method.startsWith("notifications/")) return c.body(null, 202);
          return fail(-32601, `Method not found: ${body.method ?? "?"}`);
      }
    });
  }
  return app;
}
