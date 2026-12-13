import { test } from "node:test";
import assert from "node:assert/strict";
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
