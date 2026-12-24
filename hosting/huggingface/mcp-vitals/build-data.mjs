#!/usr/bin/env node
// Rebuilds data.json: the shelter's verified replacement list plus fresh weekly download counts.
//   node build-data.mjs
import { readFileSync, writeFileSync } from "node:fs";
const at = (f) => new URL(f, import.meta.url);
const get = async (u) => { const r = await fetch(u, { headers: { "user-agent": "mcp-vitals" } }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const list = await get("https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/shelter/instead");
let period = "";
const servers = [];
for (const s of list.servers) {
  const packages = await Promise.all(s.packages.map(async (p) => {
    let weekly = null;
    try {
      if (p.registry === "npm") { const d = await get(`https://api.npmjs.org/downloads/point/last-week/${p.name}`); weekly = d.downloads; period = `${d.start} to ${d.end}`; }
      if (p.registry === "pypi") weekly = (await get(`https://pypistats.org/api/packages/${p.name.toLowerCase()}/recent`)).data.last_week;
    } catch (e) { console.warn(`no count for ${p.name}: ${e.message}`); }
    return { registry: p.registry, name: p.name, weekly };
  }));
  servers.push({ server: s.server, status: s.status, summary: s.summary, evidence: s.statusEvidence, packages, replacements: s.replacements.map((r) => ({ name: r.name, kind: r.kind, how: r.how, url: r.evidence?.[0] ?? null })) });
}
const census = JSON.parse(readFileSync(at("census.json"), "utf8"));
writeFileSync(at("data.json"), JSON.stringify({ checkedAt: list.checkedAt, period, servers, census }, null, 1) + "\n");
console.log(servers.length, "servers,", period);
