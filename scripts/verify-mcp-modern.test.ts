import { test } from "node:test";
import assert from "node:assert/strict";
import { FREE_MCP_TOOL_NAMES, LEGACY_MCP_PROTOCOLS, MCP_PROTOCOLS, machineRoutes } from "../src/api/machine";
import { decodeHeaderValue, HEADER_MISMATCH, MODERN_MCP_PROTOCOLS, UNSUPPORTED_PROTOCOL_VERSION } from "../src/api/mcpModern";

const MODERN = "2026-07-28";
const meta = (version = MODERN) => ({
  "io.modelcontextprotocol/protocolVersion": version,
  "io.modelcontextprotocol/clientInfo": { name: "verify-mcp-modern", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
});

type Reply = { status: number; version: string | null; body: { result?: Record<string, unknown>; error?: { code: number; message: string; data?: Record<string, unknown> } } };

const app = machineRoutes();
async function post(path: string, method: string, params: Record<string, unknown>, headers: Record<string, string>): Promise<Reply> {
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": "198.51.100.77", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, version: res.headers.get("mcp-protocol-version"), body: await res.json() };
}
/** A well-formed modern request: _meta in the body, the three headers mirrored. */
const modern = (path: string, method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}) => {
  const name = typeof params.name === "string" ? params.name : typeof params.uri === "string" ? params.uri : null;
  return post(path, method, { ...params, _meta: meta() }, {
    "MCP-Protocol-Version": MODERN,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
    ...extra,
  });
};

test("the endpoint advertises 2026-07-28 first and still negotiates every legacy revision", () => {
  assert.deepEqual([...MODERN_MCP_PROTOCOLS], [MODERN]);
  assert.deepEqual([...MCP_PROTOCOLS], [MODERN, ...LEGACY_MCP_PROTOCOLS]);
  assert.ok(!(LEGACY_MCP_PROTOCOLS as readonly string[]).includes(MODERN));
});

test("server/discover answers with versions, capabilities, identity and instructions from the same source as initialize", async () => {
  const out = await modern("/api/mcp", "server/discover");
  assert.equal(out.status, 200);
  assert.equal(out.version, MODERN);
  const r = out.body.result!;
  assert.equal(r.resultType, "complete");
  assert.deepEqual(r.supportedVersions, [...MCP_PROTOCOLS]);
  assert.ok((r.capabilities as Record<string, unknown>).tools);
  assert.equal(((r._meta as Record<string, { name: string }>)["io.modelcontextprotocol/serverInfo"]).name, "agent-shelter");
  assert.match(String(r.instructions), /AI Agent Shelter/);
  assert.equal(typeof r.ttlMs, "number");
  assert.equal(r.cacheScope, "public");
});

test("modern tools/list and tools/call work without initialize and carry 2026-07-28 result fields", async () => {
  const list = await modern("/api/mcp", "tools/list");
  assert.equal(list.status, 200);
  const tools = (list.body.result!.tools as { name: string }[]).map((t) => t.name);
  assert.ok(tools.includes("list_residents"));
  assert.equal(list.body.result!.resultType, "complete");
  assert.equal(typeof list.body.result!.ttlMs, "number");
  assert.equal(list.body.result!.cacheScope, "private");

  const call = await modern("/api/mcp", "tools/call", { name: "list_residents", arguments: {} });
  assert.equal(call.status, 200, JSON.stringify(call.body));
  assert.ok(Array.isArray(call.body.result!.content));
  assert.equal(call.body.result!.resultType, "complete");
  assert.ok(!("ttlMs" in call.body.result!), "only list results carry cache hints");
});

test("header validation rejects missing or mismatched headers with 400 HeaderMismatch", async () => {
  const missingVersion = await post("/api/mcp", "tools/list", { _meta: meta() }, { "Mcp-Method": "tools/list" });
  assert.equal(missingVersion.status, 400);
  assert.equal(missingVersion.body.error!.code, HEADER_MISMATCH);

  const wrongVersion = await post("/api/mcp", "tools/list", { _meta: meta() }, { "MCP-Protocol-Version": "2025-11-25", "Mcp-Method": "tools/list" });
  assert.equal(wrongVersion.status, 400);
  assert.equal(wrongVersion.body.error!.code, HEADER_MISMATCH);

  const missingMethod = await post("/api/mcp", "tools/list", { _meta: meta() }, { "MCP-Protocol-Version": MODERN });
  assert.equal(missingMethod.status, 400);
  assert.equal(missingMethod.body.error!.code, HEADER_MISMATCH);

  const wrongMethod = await modern("/api/mcp", "tools/list", {}, { "Mcp-Method": "tools/call" });
  assert.equal(wrongMethod.status, 400);
  assert.equal(wrongMethod.body.error!.code, HEADER_MISMATCH);

  // The routing header says one tool, the body runs another: the classic gateway confusion the spec forbids.
  const wrongName = await modern("/api/mcp", "tools/call", { name: "list_residents", arguments: {} }, { "Mcp-Name": "transfer_agent_funds" });
  assert.equal(wrongName.status, 400);
  assert.equal(wrongName.body.error!.code, HEADER_MISMATCH);

  const noName = await post("/api/mcp", "tools/call", { name: "list_residents", arguments: {}, _meta: meta() }, { "MCP-Protocol-Version": MODERN, "Mcp-Method": "tools/call" });
  assert.equal(noName.status, 400);
  assert.equal(noName.body.error!.code, HEADER_MISMATCH);
});

test("a base64-encoded Mcp-Name is decoded before it is compared", async () => {
  assert.equal(decodeHeaderValue("=?base64?bGlzdF9yZXNpZGVudHM=?="), "list_residents");
  assert.equal(decodeHeaderValue("plain"), "plain");
  const encoded = await modern("/api/mcp", "tools/call", { name: "list_residents", arguments: {} }, { "Mcp-Name": "=?base64?bGlzdF9yZXNpZGVudHM=?=" });
  assert.equal(encoded.status, 200, JSON.stringify(encoded.body));
});

test("an unsupported modern version gets 400 UnsupportedProtocolVersionError listing what is supported", async () => {
  const out = await post("/api/mcp", "tools/list", { _meta: meta("2099-01-01") }, { "MCP-Protocol-Version": "2099-01-01", "Mcp-Method": "tools/list" });
  assert.equal(out.status, 400);
  assert.equal(out.body.error!.code, UNSUPPORTED_PROTOCOL_VERSION);
  assert.deepEqual(out.body.error!.data!.supported, [...MCP_PROTOCOLS]);
  assert.equal(out.body.error!.data!.requested, "2099-01-01");
});

test("an unknown modern method answers 404 with -32601, and initialize is refused in modern mode", async () => {
  const unknown = await modern("/api/mcp", "no/such/method");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error!.code, -32601);
  const init = await modern("/api/mcp", "initialize");
  assert.equal(init.status, 400);
  assert.equal(init.body.error!.code, -32601);
});

test("legacy clients are unchanged: initialize still negotiates 2025-11-25 and never 2026-07-28", async () => {
  const init = await post("/api/mcp", "initialize", { protocolVersion: "2025-11-25" }, {});
  assert.equal(init.status, 200);
  assert.equal(init.body.result!.protocolVersion, "2025-11-25");
  assert.ok(!("resultType" in init.body.result!));
  const tooNew = await post("/api/mcp", "initialize", { protocolVersion: MODERN }, {});
  assert.notEqual(tooNew.body.result!.protocolVersion, MODERN, "the handshake only negotiates legacy revisions");
  const list = await post("/api/mcp", "tools/list", {}, { "MCP-Protocol-Version": "2025-06-18" });
  assert.equal(list.status, 200);
  assert.equal(list.version, "2025-06-18");
  assert.ok(!("resultType" in list.body.result!));
});

test("the free and ChatGPT endpoints are dual-era too and keep their own tool sets", async () => {
  const free = await modern("/api/mcp/free", "tools/list");
  assert.equal(free.status, 200);
  assert.deepEqual((free.body.result!.tools as { name: string }[]).map((t) => t.name), [...FREE_MCP_TOOL_NAMES]);
  const freeDiscover = await modern("/api/mcp/free", "server/discover");
  assert.equal(freeDiscover.status, 200);
  assert.match(String(freeDiscover.body.result!.instructions), /free/i);

  const gpt = await modern("/api/mcp/chatgpt", "server/discover");
  assert.equal(gpt.status, 200);
  assert.deepEqual(Object.keys(gpt.body.result!.capabilities as object), ["tools"]);
  const gptList = await modern("/api/mcp/chatgpt", "tools/list");
  for (const tool of gptList.body.result!.tools as { annotations: { readOnlyHint: boolean } }[]) assert.equal(tool.annotations.readOnlyHint, true);
});
