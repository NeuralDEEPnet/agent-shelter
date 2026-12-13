import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/api/db";
import { machineRoutes } from "../src/api/machine";

test("ChatGPT MCP only dispatches the public catalog", async () => {
  const app = machineRoutes();
  const path = "/api/mcp/chatgpt";
  const send = (method: string, params = {}, id: number | null = 1) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: id ?? undefined, method, params }),
  });
  const rpc = async (method: string, params = {}) => {
    const response = await send(method, params);
    assert.equal(response.status, 200);
    return JSON.parse(await response.text());
  };
  assert.equal((await app.request(path)).status, 405);
  const init = await rpc("initialize", { protocolVersion: "2025-11-25" });
  assert.equal(init.result.protocolVersion, "2025-11-25");
  assert.deepEqual(Object.keys(init.result.capabilities), ["tools"]);
  assert.equal((await send("notifications/initialized", {}, null)).status, 202);
  const { tools } = (await rpc("tools/list")).result;
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), [
    "list_residents", "get_resident", "list_resident_offers",
  ]);
  for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, true);
  for (const name of ["transfer_agent_funds", "resident__run", "surrender", "ask", "constructor"]) {
    assert.equal((await rpc("tools/call", { name })).error.code, -32602);
  }
  assert.equal((await rpc("resources/list")).error.code, -32601);
  assert.equal((await rpc("tools/call", { name: "get_resident" })).error.code, -32602);
  assert.equal((await rpc("tools/call", { name: "list_residents", arguments: { walletToken: "unused" } })).error.code, -32602);
  for (const name of ["list_residents", "list_resident_offers"]) {
    const { result } = await rpc("tools/call", { name });
    assert.ok(Array.isArray(JSON.parse(result.content[0].text)));
  }
});

test("discovery filters before limiting results and exposes only public fields", async (t) => {
  const marker = randomUUID();
  const app = machineRoutes();
  const fixture = {
    kind: "mcp", name: "Marine design", tagline: "Hull fit " + marker, story: "Test",
    spec: "{}", fingerprint: marker, creatorName: "Test", creatorContact: "private@example.test",
    license: "MIT", agreementHash: marker, status: "active",
  };
  const slug = "z-" + marker;
  await db.resident.createMany({ data: [
    ...Array.from({ length: 50 }, (_, index) => ({
      ...fixture, slug: "a-" + marker + "-" + index, tagline: "Other",
    })),
    { ...fixture, slug },
    { ...fixture, slug: "hidden-" + marker, status: "hibernated" },
    { ...fixture, slug: "agent-" + marker, kind: "agent" },
  ] });
  t.after(async () => { await db.resident.deleteMany({ where: { fingerprint: marker } }); });
  const call = async (name: string, args: Record<string, string>, path = "/api/mcp/chatgpt") => {
    const response = await app.request(path, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return JSON.parse(await response.text());
  };
  const search = await call("list_residents", { kind: "mcp", search: "  Hull fit " + marker + "  " });
  const rows = JSON.parse(search.result.content[0].text);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].slug, slug);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["hirePriceCents", "kind", "name", "slug", "status", "tagline"]);
  const general = await call("list_residents", { kind: "mcp", search: "Hull fit " + marker }, "/api/mcp");
  const matches = JSON.parse(general.result.content[0].text);
  assert.deepEqual(matches.map((item: { slug: string }) => item.slug), [slug]);
  const profile = await call("get_resident", { slug });
  assert.deepEqual(JSON.parse(profile.result.content[0].text), rows[0]);
  assert.equal((await call("get_resident", { slug: "hidden-" + marker })).result.isError, true);
  assert.equal((await call("list_residents", { search: " " })).error.code, -32602);
});
