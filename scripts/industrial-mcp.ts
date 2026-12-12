// Private stdio bridge. No Stripe key or database credentials on the client.
import { createInterface } from "node:readline";
import { industrialMcp } from "../src/api/industrialMcp";
const origin = new URL(
  process.env.INDUSTRIAL_ORIGIN ?? "http://127.0.0.1:3999",
);
if (
  origin.protocol !== "https:" &&
  !(origin.protocol === "http:" && origin.hostname === "127.0.0.1")
)
  throw new Error("Use HTTPS or local loopback");
const handle = industrialMcp(async (request) => {
  const endpoint = new URL(
    "/api/industrial" + new URL(request.url).pathname,
    origin.origin,
  );
  return fetch(endpoint, {
    method: request.method,
    headers: request.headers,
    body: request.method === "POST" ? await request.text() : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
}, process.env.INDUSTRIAL_AGENT_TOKEN ?? "");
for await (const line of createInterface({ input: process.stdin })) {
  const reply = await handle(line);
  if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
}
