import { test } from "node:test";
import assert from "node:assert/strict";
import { readInput, identify, stripVersion } from "./parse.js";
const id = (command, ...args) => { const r = identify({ command, args }); return r.name ? `${r.registry}:${r.name}` : null; };
test("finds the package behind each way of starting a server", () => {
  assert.equal(id("npx", "-y", "@modelcontextprotocol/server-github"), "npm:@modelcontextprotocol/server-github");
  assert.equal(id("npx", "-y", "@playwright/mcp@latest", "--headless"), "npm:@playwright/mcp");
  assert.equal(id("npx", "--package=foo-mcp@1.2.3", "foo"), "npm:foo-mcp");
  assert.equal(id("C:\\Program Files\\nodejs\\npx.cmd", "-y", "mcp-remote", "https://x.example/mcp"), "npm:mcp-remote");
  assert.equal(id("cmd", "/c", "npx", "-y", "firecrawl-mcp"), "npm:firecrawl-mcp");
  assert.equal(id("uvx", "--from", "mcp-server-sqlite==0.6", "mcp-server-sqlite"), "pypi:mcp-server-sqlite");
  assert.equal(id("uvx", "--python", "3.12", "mcp-server-fetch[all]>=1"), "pypi:mcp-server-fetch");
  assert.equal(id("docker", "run", "-i", "--rm", "-e", "TOKEN", "mcp/github:latest"), "docker:mcp/github");
  assert.equal(id("node", "/home/me/server.js"), null);
  assert.equal(id("uvx", "--from", "git+https://github.com/a/b", "b"), null);
  assert.equal(stripVersion("npm", "@a/b"), "@a/b");
});
test("reads the config shapes clients use, with comments, and never carries a secret out", () => {
  const text = `{ // mine\n "mcpServers": { "gh": { "command": "npx", "args": ["-y","@modelcontextprotocol/server-github"], "env": {"TOKEN":"ghp_SECRET//x"} }, "r": {"url":"https://h.example/mcp?key=SECRET"}, }, }`;
  const out = readInput(text);
  assert.deepEqual(out.servers.map((s) => s.name ?? null), ["@modelcontextprotocol/server-github", null]);
  assert.ok(!JSON.stringify(out).includes("SECRET"));
  assert.equal(readInput(`"gh": {"command":"npx","args":["a-mcp"]}`).servers[0].name, "a-mcp");
  assert.equal(readInput(`{"servers":{"x":{"command":"uvx","args":["y-mcp"]}}}`).servers[0].registry, "pypi");
  assert.match(readInput("{oops").error, /valid JSON/);
  assert.deepEqual(readInput("mcp-installer\npypi:mcp-server-sqlite").servers.map((s) => `${s.registry}:${s.name}`), ["npm:mcp-installer", "pypi:mcp-server-sqlite"]);
});
