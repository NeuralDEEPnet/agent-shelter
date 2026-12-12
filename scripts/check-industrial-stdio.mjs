import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
const input =
  [
    {
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "smoke", version: "1" },
      },
    },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    {
      id: 3,
      method: "tools/call",
      params: {
        name: "industrial_enclosure",
        arguments: { code: "unsupported" },
      },
    },
  ]
    .map((request) => JSON.stringify({ jsonrpc: "2.0", ...request }))
    .join("\n") + "\n";
const { status, stdout } = spawnSync(
  process.execPath,
  ["--import", "tsx", "scripts/industrial-mcp.ts"],
  {
    input,
    encoding: "utf8",
    timeout: 15000,
    env: { PATH: process.env.PATH },
  },
);
assert.equal(status, 0);
const messages = stdout
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
assert.deepEqual(
  messages.map((m) => m.id),
  [1, 2, 3],
);
assert.equal(messages[0].result.protocolVersion, "2025-11-25");
const names = messages[1].result.tools.map((tool) => tool.name);
for (const name of [
  "industrial_plan",
  "industrial_usage",
  "industrial_fit",
  "industrial_enclosure",
  "industrial_checkout",
])
  assert.ok(names.includes(name));
assert.equal(messages[2].error.code, -32602);
console.log("Private MCP stdio handshake, discovery and validation passed.");
